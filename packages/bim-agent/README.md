# @permitzip/bim-agent

An agent loop over MutinyBIM's core tools. An LLM, reached through
[`@permitzip/bim-ai`](../bim-ai/README.md), writes kit scripts; the loop sends
them through the same core tools an outside assistant uses
(`bim_script_reference` → `bim_check_output` → `bim_run_script` →
`bim_apply_output`) and gives the answers back, until the LLM answers without a
tool call.

- **Layer 6**, beside `bim-mcp`. It reaches `bim-ai` and `bim-mcp` only through
  their public exports (`__tests__/layer-guard.test.ts`).
- **No new MCP tool.** It is a caller of the core pack. It never offers the
  legacy pack switch, and refuses a server with more than the core budget.
- **Private for now** (`"private": true`).

## Use

```ts
import { startInMemoryModelServer, starterModel } from "@permitzip/bim-mcp/local";
import { agentAiClient, askPerson, runAgent, startLocalAgent } from "@permitzip/bim-agent";

const agent = await startLocalAgent({
  server, repoRoot,
  approval: () => askPerson(async (question) => (await confirm(question)) ? "yes" : "no"),
});
const ai = agentAiClient({ endpoints, router: { routes, budget: { maxTotalTokens: 400_000 } }, resolveSecret }, agent.state);
const result = await runAgent({ task: "Add a level called Level 2 at 3.5 m.", modelId: "my-model", ai, tools: agent.tools, state: agent.state });
await agent.close();
```

`mutiny agent` in `bim-cli` is this, against a running model server.

## The loop

The phases:

| Phase | What happens | Task class |
| --- | --- | --- |
| plan | one call with the tools defined but off: what will change and how to tell it worked | `plan` |
| work | the LLM calls the core tools; each answer goes back as a tool result | `script` |
| after an apply | the call that reads what landed | `review` |
| done | the LLM answers without a tool call: that answer is the summary | |
| check | when an edit was saved: one read of the model back, no LLM call | |

Routing, fallbacks and budgets are `bim-ai`'s router: give it a route for
`plan`, `script` and `review`, or a `default`. A spent token or money budget
stops the run cleanly (`status: "stopped"`, `reason: "budget"`) with every
receipt so far. A step limit does the same (`reason: "steps"`). A full context
shortens older tool answers once and retries. The summary is checked against
the apply records: a save or revision they do not show gets one request to
correct it. The rewrite cannot call tools. If the claim stands, the recorded
outcome replaces it. Unknown results require checking the model before retrying.
This checks common English claims in the final summary. Live text is provisional.

## Evidence for a saved edit

A run reports an edit as done only with evidence. After the run ends, if any
apply was saved, the loop reads the model back once through the core read tool
`bim_query_elements` (a fresh call, not the apply's own answer). It asks only
for the changed element ids, by its `ids` filter: every id the saved answers
name (`changedIds`, the confirmed writes and the action receipt), in the level
and zone the previews ran on when they all ran on one. It checks each saved revision is in the
model, each changed element is present, and each element the save reported
removed is gone (when the save did not say which ids it removed, the count of
missing ids must match the preview's deletes). The read is built from the apply
records alone: no extra LLM call. It is bounded: one read per run, at most 200
ids (the tool's own limit), and a timeout (`readBackMs`, default 15 s). Ids
past the bound, and changes a saved answer counts but does not name (it lists
at most 50), are reported as not verified (`readBack.status: "partial"`).

The result carries `outcome: { applied, verified, unverified, readBack }`, and
the summary ends with one line: `Read back at Rev 8, verified: …`, or what was
not verified and why. A read that fails, times out or disagrees is said
plainly; it never undoes or blocks the person's applied change.

## Approval

The agent never approves its own edits. The host owns the gate; the loop's
decision runs inside bim-mcp's approval gate (`agentApprovalGate`, mode
`host_decided`), after the tool has re-run and re-checked the preview, on the
same proposal a person's approval card shows.

- **`askPerson(ask)`**, the default: the person is asked about each apply.
  With no way to ask (no terminal, a CI job), nothing lands.
- **`checksGated(rehearsal)`**, a trusted mode for unattended runs: the exact
  script is first applied to a throwaway copy of the model as it is now
  (`rehearseOnCopy`, through the same core tools), and the real apply lands
  only if MutinyBIM's own verdict on the rehearsal (`bim_apply_output`'s
  `verification`) is `"verified"`. Any other verdict, a rehearsal that did not
  save, or **no `verification` field at all** (a MutinyBIM build without
  "apply verifies what landed") refuses in words. Edits that export files
  always ask a person.

Both are `AgentApproval` implementations; a host can bring its own (an Approve
card backed by a ledger).

## Provenance

Every LLM call has a `bim-ai` receipt. From them the run keeps an `AgentRun`:

```ts
{ runId, agentName, endpointId, llmModel, upstreamId, aiVendor, profile, calls,
  tokens: { input, output, cacheRead, cacheWrite, reasoning, total },
  cost: { usd, source, unpricedCalls }, verified }
```

`llmModel` is what the vendor said answered, not what was asked for. `cost.usd`
is null, never a partial sum, when any call has no price. `verified` is true
because MutinyBIM made every call itself; a record an outside client sends
about itself is read back with `verified: false` (`agentRunOf(extra, { trusted })`).

Each `bim_apply_output` call carries the AgentRun so far in its MCP request
`_meta` under `mutinybim/agent-run`: the slot every host decision already
receives as `extra`. Nothing changes in the kernel, the changeset or the
stored model format. The run's result lists every apply with its status, who
approved it, the verdict (when the build reports one) and its AgentRun.

## Tests

`npx jest packages/bim-agent`. Recorded LLM replies (OpenAI Chat Completions
SSE through the real `bim-ai` client) drive the real core tools on an
in-memory model server with the local script runner. Nothing calls a network.
