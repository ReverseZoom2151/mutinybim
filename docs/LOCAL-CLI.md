# Diagnose the local CLI

`mutiny doctor` verifies the local CLI can load. Give it a model snapshot to check that the ordinary file reader can open the snapshot without changing it:

```sh
mutiny doctor
mutiny doctor model.model.json --json
mutiny doctor --require-tool-packs
mutiny doctor --probe-opt-in-addons
```

In a source checkout, use `npm run mutiny -- doctor`. The output distinguishes a missing CLI or TypeScript loader, optional MCP pack adapter availability, and a missing, unreadable or unsupported model file. An unavailable adapter is skipped unless `--require-tool-packs` is set. JSON output contains one object with `checks`. Each check gives an ID, a status and a message. The command exits with 1 for a failed check and 2 for invalid usage.

The doctor does not start a server, enable tools, run an agent or script, read
credentials, or write a test file. It checks a single-model snapshot or an
explicit file saved by the single-machine model server or web app. For a saved
server file it reads Main and counts saved history and copies without restoring
them. It does not certify the backup or the design. Other local CLI commands
still need a single-model snapshot. There is no local read-only connection to
the hosted Postgres model server through this command. Export a file through
the authorized host first.

If the OS reports a denied write check or a read-only filesystem, the doctor
warns that the file can be read but its parent directory might not be suitable
for edits. It does not report unknown mount modes as read-only, and passing
a permission check does not guarantee a save. On Windows a successful basic
access check does not verify the directory ACL.

The default doctor validates the opt-in package list without loading it.
Pass `--probe-opt-in-addons` to explicitly load the listed trusted packages and
validate their manifests against the same rules as the local hosts. The probe
runs those packages' initialization code in the local process, as host startup
does. A requested package that is not installed, an installed package that fails
to load, and a loaded manifest refused by the host are reported separately.
No model pin or approval rights change.
