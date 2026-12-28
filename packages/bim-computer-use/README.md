# bim-computer-use

The shared base for screen work in MutinyBIM (issue #3449), slice 1. Private and
not published. Layer 6, beside `bim-agent`. It adds no MCP tool, and `bim-mcp`
and the kernel never import it.

This slice only looks and reads. It does not click, type or call a model.

## The visual QC run (#3447)

Start a disposable Showcase as in the
[local runbook](../../.agents/skills/feature-qc/references/mutiny-bim.md), then:

```sh
node --import tsx packages/bim-computer-use/src/cli.ts qc \
  --url http://127.0.0.1:3197/m/showcase-demo --sheet C-104
```

It opens the sheet in a fresh headless Chrome or Edge, waits for "Connected.
All changes saved", and looks at it in light and dark at 1600 and 1024 px. The
scheme follows the browser's colour preference, so no toggle is clicked. Each
look saves the viewport, the toolbar and the sheet paper, and runs four checks:

- controls with no accessible name (from the accessibility tree);
- text contrast of visible controls (WCAG AA);
- inline colours outside the sheet that do not come from a `--mutiny-*` variable;
- the sheet paper stays black on white.

It writes `report.json`, `trace.jsonl` and the captures to a new private folder
under the system temp folder, never in the source tree. The report lists what
could not be read in its own section. Exit codes: 0 all pass, 1 a check failed,
2 something could not be checked, 3 the run could not finish or was refused.

It never downloads a browser. Set `MUTINY_CU_BROWSER` to a Chrome or Edge
executable if it is not in the usual place.

## Safety

- **Loopback only.** The policy is built around one loopback `host:port`. A
  remote host, `file:`, `javascript:` or `data:` page is refused.
- **Fresh profile, hardened launch.** A new empty profile every run, the browser
  sandbox on, extensions, sync and background networking off. The flag list is
  data in `src/guards.ts`; a test fails if it ever holds a flag that turns the
  sandbox off or trusts a bad certificate. There is no option to use an existing
  or signed-in profile.
- **One page.** Every document request (typed, link, redirect, frame) is checked
  before it starts. New windows are closed, downloads are denied and dialogs are
  dismissed. Each is a refusal in the trace (#3508).
- **Exact method list.** The driver sends only the DevTools methods in
  `RUNNER_METHODS`. Nothing types, clicks, reads cookies or sets files. A model
  gets no methods at all.
- **Fail closed (#3498).** Reads are `known`, `absent` or `unknown`. The policy
  allows a look only on a `known` allowed origin, read in an isolated world and
  matched with the frame URL. A check that says something is absent passes only
  on a complete look.
- **Traces (#3503).** Text fields are redacted before anything reaches disk, URLs
  lose their query, and secret shapes are scrubbed. Screenshots and trees are
  stored once by `sha384` digest and kept only when the session opts in (the QC
  run does). The folder must be private to the person, or nothing is written. A
  session stops recording at a size budget.

The report keeps page and console error messages so a person can act on them.
They are kept in the private folder only and are not copied into the trace.

## Not in this slice

A marker on approval controls (slice 2), interact mode (slice 3), agent mode
(slice 4), replay and MutinyBench screen tasks (slice 5), and desktop drivers
(slice 6 onward). Network requests other than documents are not checked yet.
