# Diagnose the local CLI

`mutiny doctor` verifies the local CLI can load. Give it a model snapshot to check that the ordinary file reader can open the snapshot without changing it:

```sh
mutiny doctor
mutiny doctor model.model.json --json
mutiny doctor model.model.json --expect-revision 42 --json
mutiny doctor --sqlite-file offline-library.sqlite --json
mutiny doctor --require-tool-packs
mutiny doctor --probe-opt-in-addons
```

In a source checkout, use `npm run mutiny -- doctor`. The output distinguishes a missing CLI or TypeScript loader, optional MCP pack adapter availability, and a missing, unreadable or unsupported model file. An unavailable adapter is skipped unless `--require-tool-packs` is set. JSON output contains one object with `checks`. Each check gives an ID, a status and a message. The command exits with 1 for a failed check and 2 for invalid usage.

With `--expect-revision`, supply the exact nonnegative revision you expect
in the snapshot or saved Main. A readable older file reports `stale` and a
later one reports `newer`. Both fail the check. Missing files, read failures
and malformed models report `missing`, `unreadable` and `invalid_model`
respectively. A revision alone does not establish model identity or freshness
relative to a server. This option requires a model file and cannot be used with
the SQLite header check.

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


## Offline SQLite header

Use `--sqlite-file` with an authorized offline copy and a plain local
`.sqlite`, `.sqlite3` or `.db` filename. Do not combine it with a model filename.
The doctor reads at most 24 header bytes and file metadata. It reports the
recognized SQLite page size and rollback or WAL file format, not a live
database setting. It does not open a database connection, read schema or table
data, touch sidecars, run recovery or validate integrity.
[SQLite database file format](https://www.sqlite.org/fileformat2.html#the_database_header)

Mount evidence is separate from header format. The selected file's OS
write-access check can report that the filesystem is read-only. Access denial,
an inconclusive result, or even a permitted check does not prove a writable
mount. No test write is made. As with ordinary file reads, the operating system
may maintain its own last-access metadata.

The local firm-part library has a SQLite option. Web accounts and other app
metadata may also use SQLite, but the local model heads are saved JSON. A
recognized header does not prove which application owns the file or what it
stores. Hosted Postgres is still outside this check. Use the authorized host
to obtain a model snapshot for model-level diagnostics.
