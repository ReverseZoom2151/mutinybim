# bim-computer-use

The shared base for screen work in MutinyBIM (issue #3449), slice 1. Private and
not published. Layer 6, beside `bim-agent`. It adds no MCP tool, and `bim-mcp`
and the kernel never import it.

This slice only looks and reads. It does not click, type or call a model.

## The visual QC run (#3447)

In one terminal, start a fresh Showcase with the disposable mode enabled.
Leave it unopened. This mode binds to 127.0.0.1, uses the in-memory model
server, and disables local linked files, saved drawing sets and custom libraries.
It serves the Showcase's own mesh files from memory, read-only, and keeps no others.

```sh
BIM_DEV_DISPOSABLE_QC=1 npm run demo
```

In another terminal, run the check and stop the demo afterwards.

```sh
node --import tsx packages/bim-computer-use/src/cli.ts qc \
  --url http://127.0.0.1:3095/m/showcase-demo --sheet C-104
```

The runner checks the local demo receipt, the exact sheet, the resolved theme
and the editor's saved state before retaining images. A different server run,
another connected editor or a change to Main invalidates the run. Use one or
two distinct widths with `--width`. The default pair exercises both layouts.

It opens the sheet in a fresh headless Chrome or Edge, waits for "Connected.
All changes saved", and looks at it in light and dark at 1600 and 1024 px. The
scheme follows the browser's colour preference, so no toggle is clicked. Each
look saves the viewport, the toolbar and the sheet paper, and runs four checks:

- controls with no accessible name (from the accessibility tree);
- text contrast of visible controls (WCAG AA);
- inline colours outside the sheet that do not come from a `--mutiny-*` variable.
  A decorative data swatch is left alone and named in the check's "not read"
  line as a data colour (not checked): an `aria-hidden` element with no text,
  24 px or smaller, whose only literal colour is its background (the active
  work group's dot shows the colour its owner chose). Any other literal colour
  is a finding;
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
- **Traces (#3503).** Only verified screenshots are kept as blobs, once per
  digest. Accessibility trees stay in memory. Reports omit console and page
  error text. The runner requires a private folder outside source trees and
  stops recording at its size budget. A missing capture or failed report write
  prevents a pass.

## Consent (#3501)

`src/consent.ts` records the person's opt-in as a grant. Our code makes the
request from the policy: a random nonce, the mode, the policy's digest, the
hosts, actions and limits, a summary we wrote, a two-minute expiry, the grant's
idle and absolute timeouts, and a `sha384` digest over all of it.

- **Only the terminal answers.** `askInTerminal` asks in an interactive
  terminal only, never on piped input. Only `yes` allows. Anything else, end of
  input or no answer before the request expires is no. An answer object made
  anywhere else (a file, an environment variable, a tool argument, a model
  message) is refused, even with the right fields.
- **The answer quotes the digest.** A changed request, another request's
  answer, an expired request or a policy changed since asking is a refusal.
- **The grant covers only that request.** Its mode, policy, actions and hosts.
  Read-only does not cover interact, and interact will not cover desktop. It
  ends after the idle timeout (5 min by default) or the absolute timeout (the
  policy's session limit by default), or if the clock goes backwards.
  `revoke()` is the stop key. An ended grant never comes back.
- **Trace header.** `grant.header()` gives the request digest, the summary
  shown and the answer time.

The grant allows screen work only. It never approves a model edit. The QC
runner does not ask for it yet; wiring it in is the next step.

## Not in this slice

A marker on approval controls (slice 2), interact mode (slice 3), agent mode
(slice 4), replay and MutinyBench screen tasks (slice 5), and desktop drivers
(slice 6 onward).
