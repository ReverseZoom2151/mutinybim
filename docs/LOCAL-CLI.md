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
