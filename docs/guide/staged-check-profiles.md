# Check a saved model with pinned firm and project profiles

Use the staged form of the local CLI check to preview how an exact saved model fares under stricter checks. It is read-only. Running the `issue` stage does not issue a drawing, save a model, or grant approval.

```text
mutiny check building.model.json --stage review --firm-profile firm.json --firm-sha512 <sha512> --project-profile project.json --project-sha512 <sha512> --json
```

All inputs to this command are local. Each optional profile file must be paired with the lowercase SHA-512 of its exact bytes. Copy the hash from your retained configuration, not from an unverified replacement. Omit both flags to skip a layer. Without a stage or profile flags, the existing CLI check is unchanged.

A firm profile for a synthetic example could use this definition.

```json
{
  "schema": "mutiny.check-profile/v1",
  "id": "sample-firm",
  "revision": 1,
  "layer": "firm",
  "stages": {
    "review": [
      { "rule": "view-shows-nothing", "version": 1, "severityFloor": "warning" }
    ],
    "issue": [
      { "rule": "view-shows-nothing", "version": 1, "severityFloor": "error" }
    ]
  }
}
```

A project profile uses `"layer": "project"`. It uses the same schema and can add checks or raise a severity floor, but cannot take away a firm or base check. Stronger findings emitted by the rule are not weakened. At successive stages the starting rulesets are coordination, default and issue. Explicit requirements apply at their stage and later. Unknown rule IDs or versions, edit-only rules and unexpected fields fail rather than disappearing from the check.

A named rule may use `"requireAvailable": true`. If a required rule cannot be checked, the result fails and names the reason, even with no lint findings. This command checks a native snapshot only. It does not read linked files or compare edits. Use the native host for checks that require linked models or edit context. A rule listed as available can still have no applicable elements.

The JSON receipt identifies the saved model revision, exact model bytes, exact profile bytes and the resolved configuration. It keeps availability evidence separate. Diagnostic display is capped, but error counts, required checks and exit status consider all results. This is not a compliance determination.

## Review a script before saving a candidate model

Use the same policy flags with `run-reviewed` to check a script against the model it would produce. This is a separate local workflow. It does not change ordinary `run` or grant approval on a server.

```text
mutiny run-reviewed change.ts --model building.model.json --stage issue --firm-profile firm.json --firm-sha512 <sha512> --json
mutiny run-reviewed change.ts --model building.model.json --stage issue --firm-profile firm.json --firm-sha512 <sha512> --approved-plan-sha512 <planSha512> --out reviewed.model.json --json
```

The first invocation performs the normal syntax check and native preview, then applies the proposal only to a disposable in-memory model so the fuller lint runs against the candidate. A blocked candidate gets diagnostics but no approval hash. A passing candidate gets a hash covering the exact source model and script bytes, inputs, native output, check configuration and observed findings. Check the report before using the hash. The second invocation repeats those checks and refuses stale evidence. It publishes only to a new file, never replacing the source model or an existing destination.

This lane reviews model edits only. Requested rendered images and exports are rejected without publishing files. Use the existing saved-revision export workflow separately. The local script runner is for scripts you trust, and the approval hash represents an explicit CLI instruction, not a signature or authorization to issue drawings.

## Opt-in pre-issue check on local model exports

Start the existing file-backed MCP server with a pinned declarative profile:

```text
mutiny mcp model.json --issue-firm-profile firm.json --issue-firm-sha512 <hex>
```

The optional project pair is `--issue-project-profile` and `--issue-project-sha512`. No settings change without these flags. The issue-stage profile bytes are checked at startup and reopened by exact digest before every saved-model artifact. The profile runs on the complete native saved revision, not the script's selected working area. Required unavailable checks, validation issues and configured lint errors block the file. The writer is not called if the checked revision is no longer current.

An editing preview still only lists the intended exports. Approval can save the model edit and then withhold its file if the saved revision fails the check. A read-only script uses the same optional check on its saved revision. The flags do not install a tool, change library exports, grant access, or publish or issue an engineering deliverable.
