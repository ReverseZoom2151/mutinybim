# Mutiny command-line model files

Run `node packages/bim-cli/bin/mutiny.mjs help` from the repository to see
the commands.

## Ask an agent to work on a running model

Start a disposable Showcase with `npm run demo`. For a local OpenAI-compatible
server, save this example as `endpoint.json` and substitute the address and
model name your server uses.

```json
{
  "id": "local",
  "stack": "openai-compatible",
  "dialects": ["openai-chat"],
  "baseUrl": "http://127.0.0.1:8000/v1",
  "auth": { "scheme": "none" },
  "models": { "main": { "upstreamId": "my-local-model" } }
}
```

```sh
node packages/bim-cli/bin/mutiny.mjs agent "Use the grouped lengths example to add a sample window. Report its width." --model-server ws://127.0.0.1:3095/sync --model showcase-demo --endpoint endpoint.json --max-steps 12
```

Use a trusted endpoint. It receives the task and tool results, which may
contain model data. The local script runner executes generated scripts during
preview with your user permissions. Approval controls saving an edit.
For a bearer token, set the environment variable and use
`"auth": { "scheme": "bearer", "secretRef": "env:MUTINYBIM_AI_KEY" }`.

Without an endpoint file, `MUTINYBIM_AI_BASE_URL` and `MUTINYBIM_AI_MODEL`
name one OpenAI-compatible address (a firm proxy or a local server), with
the key in `MUTINYBIM_AI_KEY` if it needs one. Every call goes there and
nothing falls back to another address.

The default `--approve ask` requires a terminal and a yes for each edit.
With `--approve checks`, an unattended save requires a verified rehearsal
of the same output on a copy. Builds without verification refuse the save.
Use ask mode for exports and external analysis.

For a read-only comparison on Showcase G-025, ask the agent to run the
`ai-summary-check` example and report level names and the wall count.
Provider text streams to stderr. Press Ctrl+C to cancel the current reply
or pending approval. A cancellation or provider refusal exits 1 and leaves
earlier saved changes in place. A refusal during planning stops the run.

Read the Edits line or the `applies` array in `--json` to see what landed.
Exit code 0 means the conversation finished, including a declined proposal.
See [bim-agent](../bim-agent/README.md) for routing and receipts.

## Export a quantity handoff from a saved revision

```sh
node packages/bim-cli/bin/mutiny.mjs export quantities saved.model.json --sheet Q-101 --schedule lower-wall-quantities --revision 1 --out handoff.zip
```

Name the saved sheet and a native class-list takeoff view placed on it. The
command requires the revision you expect. Use `--snapshot-sha256` when you
also have the canonical saved model digest. It refuses to overwrite an existing
package or to print a takeoff that extends past the drawing area.

- `quantities.xlsx` has the schedule as printed, numeric native quantities
  with their units and measured basis, and the contributing element IDs.
- `drawing.pdf` is the complete selected sheet. Scoping the takeoff doesn't
  remove geometry, notes, or other views from that sheet.
- `report.json` records the same rows, the actual contributors, exclusions
  and the snapshot identity. `receipt.json` records the exact size and
  SHA-256 of each artifact.

This is a local estimating handoff, not an issued drawing. Procurement-only
items and PDF measurements are not model quantities. The scope is the selected
schedule's native items and visible quantity columns, not all quantities on the
sheet. Schedules that include linked model rows and sheets requiring
host-supplied image bytes aren't supported by this command.

To try it with synthetic data:

```sh
node packages/bim-cli/bin/mutiny.mjs new test.model.json
node packages/bim-cli/bin/mutiny.mjs run packages/bim-cli/__tests__/fixtures/quantity-package.ts --model test.model.json --apply
node packages/bim-cli/bin/mutiny.mjs export quantities test.model.json --sheet Q-101 --schedule lower-wall-quantities --revision 1 --out test-handoff.zip
python packages/bim-cli/__tests__/fixtures/verify-quantity-package.py test-handoff.zip 5.432
```

The last step is an optional independent verification with OpenPyXL and
PyMuPDF. It reads the workbook and the PDF back and checks them against the
fixture's known dimensions and the recorded hashes.
