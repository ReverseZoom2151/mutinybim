# Check a local MutinyBIM CLI setup

Run `mutiny doctor` to see whether Node and the local CLI load. To also
open a model file without editing it, pass its path.

```sh
mutiny doctor
mutiny doctor office.model.json --json
```

In a source checkout, use `npm run mutiny -- doctor` instead. The command
doesn't start a model server, run a script, or access an online service.
It doesn't write a file. Opening a model confirms it can be read by the CLI,
not that the design passes its checks.

Each check is `ok`, `failed`, or `skipped`. Without a path, the model check
is skipped. The exit code is 1 if any check fails, or 2 if the arguments
aren't understood. `--json` writes one report with the checks to standard
output, even if the package loader isn't installed.

## Model compatibility and earlier saves

When a path is given, the model check also includes a read-only receipt.

- `readable` means the current snapshot was read and no checked version gap
  was found. It doesn't validate the design or the full model schema.
- `legacy-readable` means the reader decoded older settings in memory, or
  the model still contains older records with registered edit upgrades. The
  command doesn't perform or save those record upgrades.
- `unsupported-newer` means a record from a registered kind has a schema
  version newer than this CLI's. `not-assessed` means the CLI couldn't
  establish compatibility for an unrecognized record version.
- `read-with-omissions` means the settings reader left out supplied content.
  The original remains untouched. This does not count as a successful check.

The CLI checks the existing `.bak` sidecar, which local writes use for a
previous saved copy. It reports an earlier revision only if the backup is
readable and has the same model ID and a lower revision. If those facts can't
be verified, the receipt says why. A previous save isn't an unsaved autosave.
This CLI has no separate unsaved autosave store, and the doctor never restores
or overwrites either file. Each file is read up to 64 MiB.
