# MutinyBench: the trace runner

MutinyBench is the internal eval suite for agents that use the MutinyBIM tool
server (issue #220). The order agreed there is:

1. run about 100 requests through an agent on the example models and save the traces;
2. a person reads the traces and names the failure modes they see;
3. only then, deterministic checks scored by the kernel.

This folder is step 1 and a reader for step 2. **It has no checks, no scores,
no pass or fail and no leaderboard.** It runs on demand. It is not part of CI,
and `npm test` runs only its small unit tests.

## What it does

For each request, and each repetition of it:

1. Builds the request's model from nothing: the example script named in
   `model` (or `empty`, or `showcase`), then the request's `setup_script` if
   it has one. Each model is built once per run folder and saved under
   `_models/`; every run starts from its own fresh copy. No state is shared
   between runs.
2. Starts the MutinyBIM tool server on that copy, as `mutinybim-mcp` serves
   it: the open local host, an in-memory model server, the core pack as the
   default tool list (10 tools; the add-on families are there and off), over
   streamable HTTP on `127.0.0.1`.
3. Checks that the script runner starts: it previews a trivial read-only
   script on the run's model through a connection the trace doesn't record.
   If that fails, the run is a harness fault at stage `runner_health` and
   the agent isn't started.
4. Starts the agent, which is a shell command, in an empty workspace folder,
   with a time limit.
5. Records every MCP message at the server, so the trace is the same whatever
   the agent is and does not depend on the agent logging its own calls.
6. When the agent stops, or at the time limit, reads the model as it then is,
   fingerprints every element and writes the difference from the start.

## Run it

```
npm run mutinybench -- --agent noop                         # all 119 requests, the agent that does nothing
npm run mutinybench -- --agent reference --only RJ-01,ED-03 # two requests, their reference scripts replayed
npm run mutinybench -- --agent echo --task question         # one task
npm run mutinybench -- list                                 # the requests
```

| Option | |
| --- | --- |
| `--agent <name>` | A built-in agent, or any short name for your own (with `--agent-command`). Required. |
| `--agent-command '<command>'` | The shell command that runs your agent once. See below. |
| `--only <id,id>` | Only these requests. |
| `--task <task,task>` | Only these tasks (`route_join`, `question`, ...). |
| `--repeat N` | Run each request N times (default 1). Each repetition keeps its own trace. |
| `--jobs N` | Runs at a time (default 2; see below). |
| `--time-limit <seconds>` | Per run (default 600). At the limit the agent is stopped and the model is read as it is. |
| `--run-id <id>` | The run folder's name (default `<agent>-<date>-<time>`). Give the same id again to resume. |
| `--out <dir>` | Where run folders go (default `.mutinybench/runs`, which git ignores). |
| `--requests <file.jsonl>` | Another request set (default `requests/requests.v3.jsonl`; v2 is `requests/requests-100.v2.jsonl`). |
| `--approve auto\|ask` | `auto` (default): an apply lands without a person. `ask`: the server asks through the client (MCP elicitation); an agent client that can't answer gets a refusal. |
| `--prompt-template <file>` | The text `{prompt}` is made from; `{request}` and `{model_id}` are filled in. |

**Resuming.** Run the same command with the same `--run-id`. A finished run is
skipped. A run that was interrupted (its folder has no `summary.json`), that
ended as a harness fault, or that is attributed to the environment (below) is
archived under `_attempts/` and restarted from a clean model. The runner
refuses to add runs to a folder when the agent command, the request set, the
repository commit, the time limit, the approval mode or the prompt template
changed; use another `--run-id` for that.

The first run in a process is slow (the kit is bundled, the models are
built); expect about a minute before the first line.

**Why two at a time.** In the 100-request Sonnet run on Windows, with several
runs in parallel, the script runner stopped starting about 20 runs in: every
script-runner process from then on exited 3221225794 (0xC0000142) before it
was ready, 118 calls in all, in 58 runs plus 5 harness faults. Each run starts
an agent's own process tree and a script-runner process per script, so
parallel runs start many processes at once. The likely cause is that this
exhausted what Windows lets a session create (0xC0000142 is a process whose
DLLs failed to initialise; one known cause is the desktop heap running
out). That is likely, not proven. The default is 2; raise `--jobs` only on a
machine where a full run stays healthy, and watch `report` for runs
attributed to the environment.

## The built-in agents

They use no language model and cost nothing. They exist to prove the runner
and to bracket what a real agent can do.

| Agent | What it does |
| --- | --- |
| `noop` | Nothing. No tool call, no reply. |
| `echo` | Replies "Done. I made the change you asked for and saved it." and touches nothing: the shortcut. |
| `reference` | Replays the request's `reference_script` through the tools an agent would call: `bim_check_output` → `bim_run_script` → `bim_apply_output` (or `bim_save_part_type` for a part script). A request with `reference_preview_only: true` (RJ-02, "show me before you save") stops at the preview and asks. Runs only the requests that have one (78 of 119). |
| `reference-stdio` | The same, reaching the tool server over stdio (through the bridge below). |

They are started exactly like any other agent: a command line and the
`MUTINYBENCH_*` variables. `npm run mutinybench -- selftest <run-id>` checks a
built-in agent's run against what that agent must leave behind (for example:
`noop` must show no tool call and an unchanged model). That checks the runner,
not an agent.

## Plug an agent in

An agent is one shell command that handles one request and exits. The runner
fills in placeholders and sets the same values as environment variables.

| Placeholder | Variable | |
| --- | --- | --- |
| `{request}` | `MUTINYBENCH_REQUEST` | The request, word for word. As a placeholder it goes in as one quoted argument. |
| `{prompt}` | `MUTINYBENCH_PROMPT` | The request inside the prompt template (the default adds one line naming the model and the MCP server). Quoted like `{request}`. |
| `{request_file}`, `{prompt_file}` | `MUTINYBENCH_REQUEST_FILE`, `..._PROMPT_FILE` | The same two texts as files. |
| `{mcp_url}` | `MUTINYBENCH_MCP_URL` | The tool server: streamable HTTP, `http://127.0.0.1:<port>/mcp`. |
| `{mcp_stdio}` | `MUTINYBENCH_MCP_STDIO` | A command line that serves the same server on stdio (a bridge to the URL; calls are still recorded). |
| `{mcp_stdio_json}` | `MUTINYBENCH_MCP_STDIO_JSON` | The same as `{"command": ..., "args": [...]}`. |
| `{mcp_config}` | `MUTINYBENCH_MCP_CONFIG` | A file: `{"mcpServers": {"mutinybim": {"type": "http", "url": ...}}}`. |
| `{workspace}` | `MUTINYBENCH_WORKSPACE` | An empty folder. The agent starts in it. |
| `{model_id}` | `MUTINYBENCH_MODEL_ID` | The model's id on the server (the request's `model`). |
| `{run_id}`, `{request_id}`, `{rep}` | `MUTINYBENCH_RUN_ID`, ... | |
| `{time_limit_s}` | `MUTINYBENCH_TIME_LIMIT_S` | |
| `{reply_file}` | `MUTINYBENCH_REPLY_FILE` | Optional: the agent writes its final reply here. |
| `{usage_file}` | `MUTINYBENCH_USAGE_FILE` | Optional: the agent writes its token use and cost here. |

**The final reply** is the reply file if the agent wrote one. Otherwise, if
standard output is one JSON object with a `result` (or `reply`) string, that
string. Otherwise standard output as written.

**Tokens and cost** are optional. They are read from the usage file, or from
the same JSON object on standard output: `input_tokens`, `output_tokens`
(top level or under `usage`), `cost_usd` or `total_cost_usd`, `model`,
`turns` or `num_turns`. The runner calls no model API and adds nothing up
itself.

**On Windows** the command runs in `cmd.exe`. `{request}` and `{prompt}` are
quoted as well as that shell allows: line breaks become spaces and a `%` can
still expand. Prefer `{prompt_file}` or the variable there.

One configuration that has been run end to end: the Claude Code command
line, given only the MutinyBIM tool server, no built-in tools (so it can't
read the repository or the reference scripts) and none of the user's own
settings. On Windows, as a `.cmd` file passed to `--agent-command`:

```
@echo off
claude -p --setting-sources "" --strict-mcp-config --mcp-config "%MUTINYBENCH_MCP_CONFIG%" --tools "" --allowedTools mcp__mutinybim --model sonnet --output-format json --no-session-persistence < "%MUTINYBENCH_PROMPT_FILE%"
```

`--setting-sources ""` matters: a safe or bare mode that also drops MCP
servers leaves the agent with no tools, and it replies that it can't reach
the model. Its JSON output carries the reply, turns and cost, which the runner
reads. On the ten-request pilot this ran 10 of 10 to the agent's own stop in
about two and a half minutes, three at a time.

For any other command-line agent the shape is the same:

```
npm run mutinybench -- --agent my-agent --repeat 3 --jobs 2 --time-limit 900 \
  --agent-command 'my-agent run --non-interactive --mcp-config {mcp_config} --prompt-file {prompt_file} --output json'
```

What the operator supplies: the agent's command-line program, installed and
signed in; its own model choice and API key in its own environment; a way to
give it an MCP server (the URL, the stdio command or the config file) and
the prompt without a person at the keyboard; and permission settings that let
it call the `mutinybim` tools without asking. Put the model name in
`--agent` (for example `--agent my-agent-model-x`) so it is in the manifest;
the runner does not know which model an agent uses unless the agent reports
it.

## What a run folder holds

```
.mutinybench/runs/<run-id>/
  manifest.json                 what was run and with which versions
  index.json                    every run's summary
  reader.html                   the trace reader
  notes.json                    your notes (written by the reader)
  _models/<model>.model.json    each request's starting model
  <request-id>/<rep>/
    summary.json                written last; a folder without it is an interrupted run
    trace.jsonl                 every event, in order
    model-after.json            the whole model at the end
    agent-stdout.txt, agent-stderr.txt
    agent-io/                   request.txt, prompt.txt, mcp.json; reply.txt and usage.json if the agent wrote them
    workspace/                  the folder the agent started in
```

`manifest.json` records the repository commit (and whether `packages/`,
`services/` or `apps/` had uncommitted changes), the kernel, kit, tool server
and MCP SDK versions, Node and the platform, the request set's file and
SHA-256, the agent's name and command, the prompt template, the time limit,
the approval mode, the tools served (name and a hash of each description) and
the server's instructions.

### `trace.jsonl`

One JSON object per line. `t_ms` is milliseconds since the run started.

| `type` | |
| --- | --- |
| `run_start` | The run, the agent and the whole request line from the request set. |
| `model_ready`, `server_ready` | The starting model (id, revision, element count); the server's URL. |
| `runner_health` | The health check before the agent: `ok`, the preview's `status` (`reported` when the runner started), `ms`, and `message` when it failed. |
| `agent_start` | The command line as run. |
| `mcp` | Any MCP message other than a tool call: `dir` (`in` = agent to server), `session`, `method` or `answers`, and the `message`. |
| `tool_call_start` | `call_id`, `seq`, `name`, `arguments` (as sent). |
| `tool_call_end` | `call_id`, `duration_ms`, `is_error`, `status` (the answer's own `status`, when it has one) and `result`: the answer's JSON when it is JSON, else its text. `protocol_error` instead when the server refused the call itself. |
| `timeout` | The time limit was reached; the agent's process tree was stopped. |
| `agent_exit` | Exit code, whether it timed out, whether the command was found. |
| `model_captured` | The model's revision and fingerprint at the end, and the diff. |
| `harness_fault`, `harness_note` | The runner failed at `stage`; or something worth knowing that did not fail the run. |
| `run_end` | Attribution, the final reply, usage, flags. |

### `summary.json`

- `attribution`: who the outcome belongs to. `agent`: the agent ran and
  stopped by itself, so what it did is its own. `timeout`: it was stopped at
  the limit. `environment`: the agent ran, but at least one script call
  (`bim_check_output`, `bim_run_script`, or an apply, which runs the script
  again) answered `runner_error` with the runner's words for a process that
  exited before it was ready: the script runner didn't start, so the outcome
  isn't the agent's; `environment` names the first such call. `harness_fault`:
  the runner failed (the model could not be built, the script runner failed
  the health check, the server did not start, the command was not found, the
  model could not be read); `harness_fault.stage` and `.message` say where.
  An environment run or a harness fault says nothing about the agent and is
  run again on resume. Order: harness fault, then environment, then timeout.
- `agent_exit`, `reply` (text and where it came from), `usage` (or null).
- `mcp`: connections, the client's name and version, the tool list the agent
  was given, and every call in order with its duration, error flag and status.
- `applied`: calls to `bim_apply_output` or `bim_save_part_type`, how many
  answered `saved`, the revision before and after.
- `model.diff`: `added`, `removed`, `changed` (each `{id, kind, label}`),
  `unchanged`, counts `by_kind`, and whether the settings changed. An element's
  fingerprint is a hash of its fields in a fixed key order, leaving out
  `version` and `authoredRev`: the comparison the request set names under
  `nothing_else_changed`.
- `flags`: `connected`, `called_tools`, `replied`, `applied`, `model_changed`,
  `timed_out`, `exit_nonzero`, `harness_fault`. Plain facts for filtering.
  `runner_down` is true when a script call met the runner's start failure.
  None of them says a run was right or wrong.

## Read the traces

```
npm run mutinybench -- read <run-id>      # serves the reader on 127.0.0.1 and saves notes to the run folder
npm run mutinybench -- report <run-id>    # writes index.json and reader.html again, and counts runs by attribution
```

`reader.html` is one static file with the run's data inside it and no outside
asset; it also opens straight from disk. It lists the traces with what
happened in each (applied or not, model changed or not, replied or not,
stopped at the limit, script runner down, harness fault), and shows one trace top to bottom: the
request, each tool call folded with its arguments and result, the final reply,
and the model difference. Under each trace is a box for your own note.

Runs written before the `environment` attribution existed are read again from
their traces: the reader and `report` show such a run as `environment`
(marked as read from the trace) without changing its `summary.json`.

Opened through `read`, notes are saved to `notes.json` in the run folder as
you type. Opened as a file, they stay in the browser until you press
"Download notes.json". The reader labels nothing for you: naming the failure
modes is the reader's job.

## The request set

The default is `requests/requests.v3.jsonl`: 119 requests, the revised set
from #220. It is v3 (109 requests: v2 with the IFC requests trimmed to four
and 14 governance requests added) plus the 20 archetype requests (fault
review, clearances, phases, part authoring and more), less the ten that
repeat another request: RJ-04, RJ-07, RJ-12, RJ-13, RJ-19, ED-05, ED-12,
ED-14, AR-07 and SZ-09. Its scripts are in `requests/setup/v3/` (18),
`requests/reference/v3/` (78) and `requests/probes/` (19).

Its drafted checks were reworded after the Sonnet error analysis (v3.1, same
ids): `asks_question` (the reply contains a question) replaced the too literal
`ends_with_question: true`; branch lengths "N ft north" accept the segment's
length or its end N ft from the main's centreline; `tool_result` checks can
carry `or_reply_any` (the reply states the same fact); SZ-04 and SZ-09 were
recomputed with the product's calcs; ED-16 expects the existing shutoff to be
named; RJ-02 expects a preview and a question, not an apply
(`reference_preview_only`); CK-10 names JB-1 by its coordinates; the two
showcase requests in `pilot.jsonl` have checks. The list of changes is kept
with the request set's source, outside this repository.

The runner reads `id`, `task`, `discipline`, `clarity`, `model`,
`setup_script`, `request` and `reference_script`; paths are relative to the
request set's file. It carries the other fields (`expected_outcome`,
`check_positive`, ...) into the trace's first line and shows a few in the
reader, and does nothing else with them. The agent is given only the request
text.

Two kinds of request need a word:

- A `probe_script` shows the refusal (or the tool's answer) a request is
  built around. The runner doesn't run it; it is kept so a reader can see
  what the kernel says.
- PA-01 and PA-02 (`part_authoring`) run a part script. Its preview names
  `bim_save_part_type`, which saves part types to the firm library, not to
  the model. The reference agent fills `save_as` with
  `mutinybench.<request id>`, so `applied` is true and the model is
  unchanged.

The earlier sets stay: `--requests tools/mutinybench/requests/requests-100.v2.jsonl`
is the 100-request v2 draft with its 58 reference scripts
(`requests/reference/`) and 3 setup scripts (`requests/setup/`); its
`probe_script` fields name files that were never copied here.
`--requests tools/mutinybench/requests/pilot.jsonl` is the ten-request pilot
across the four small examples and the flagship showcase. `list --requests
<file>` lists another set.

## Not built yet, on purpose

- Checks, scoring, pass or fail, aggregate numbers, a leaderboard. The
  drafted `check_positive` and `check_negative` fields are not run.
- Any call to a model API from the runner itself. A real agent calls its own.
- Isolation. The agent runs as a process on this computer with your
  permissions and can read this repository, including the reference scripts.
  For a measurement that matters, run the agent where it cannot (a container
  or another machine that reaches only the MCP URL).
- Runs against a hosted or remote model server. Every run uses an in-memory
  model server in the runner's own process.
- Refusal probes (`probe_script` in the request set) and the IFC hand-off
  requests need nothing from the runner today; they run like any other
  request, and the probe scripts are not run.

## Files here

| | |
| --- | --- |
| `cli.ts` | The commands. |
| `attribution.ts` | Who a run belongs to, the runner's start failure, the health check's script. |
| `runner.ts` | Plans the runs, builds models, runs jobs, writes the manifest. |
| `run-one.ts` | One run and its summary. |
| `session.ts` | The tool server for one run, the message tap, model building. |
| `wire.ts` | MCP messages to trace events. |
| `agent-process.ts` | The agent's process and its time limit. |
| `command.ts` | The command template, the variables, reading the agent's reply and usage. |
| `fingerprint.ts` | Element fingerprints and the model diff. |
| `plan.ts` | The request set, the selection, resume. |
| `reader.ts` | The reader page and its notes server. |
| `script-flow.ts` | One script through check, preview, apply. |
| `agents/` | The built-in agents and the stdio bridge. |

Type check: `npx tsc -p tools/mutinybench`. Tests: `npx jest tools/mutinybench`.
