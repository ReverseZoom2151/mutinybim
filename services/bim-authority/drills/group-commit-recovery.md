# Group commit recovery drill

Run this opt-in drill from the repository root with Node 22.13 or newer, Python
3, the root and authority dependencies installed, and a local PostgreSQL
installation. Run it as a non-root user.

```sh
npm ci
npm ci --prefix services/bim-authority
python3 services/bim-authority/drills/group-commit-recovery.py --pg-bin /path/to/postgres/bin
```

Omit `--pg-bin` when `initdb`, `pg_ctl`, and `psql` are already on `PATH`.
Use `--tmp-dir /path/to/scratch` to choose where the temporary cluster lives.
For a quick first run, add `--case durable-replay`.
The runner starts PostgreSQL on a private loopback port using the local,
disposable identity, and authority migration SQL. It never accepts a path to
an existing cluster or a database URL. It stops its cluster on exit and needs
no deployed service, real project data, or model-provider account.

- **Durable save retry.** Replay the formal save pilot's `WitnessDurableReplay`
  with the real Postgres store. One process is killed after its write returns
  and before the client receives an answer. After the database lease expires,
  a different process returns the original revision for the same key and
  command without adding any rows. Changing the command under that key is
  refused and leaves the same durable state.
- **Batch rollback.** A database trigger refuses the second outcome in one
  statement with two decided edits. Neither request is acknowledged and the
  durable revision, elements, connections, settings, journal, and outcomes
  are unchanged. Removing the trigger and retrying through a new process
  commits both requests in one batch.
- **Snapshot and journal agreement.** Replay `WitnessTwoRevisions` and restart
  the owner. Its snapshot must equal the original synthetic model plus the
  persisted journal. Dropping the last journal entry must differ.

The child process runs the shipping sequencer and Postgres store. Private IPC
holds the real write and reply boundaries without a timing guess. The drill
does not launch the WebSocket server, stop PostgreSQL mid-transaction, model
disk loss, assess checkpoints or purging, or prove untested schedules safe.
The earlier `group-commit-store.ts` drill already covers the old owner's
**unwritten** batch.
