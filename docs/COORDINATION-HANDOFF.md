# Review and release a local coordination package

`mutiny handoff` works with a saved MutinyBIM model and files on your computer. It does not publish an issue, change model permissions, send mail, produce a public link or upload files. Pick an explicit destination. Existing files and directories are never overwritten.

The operator supplies the current model head, source inventory, and a reviewed local key roster. That roster is the local authority for this command. A verified local key is not a hosted account login, professional licence, seal, or independent certification of the roster. If the hosted project has its own signing or issuance procedure, use it for the actual issue. The local package can respect current local sheet-approval context supplied in the request, in addition to the issue holds in the model.

## 1. Prepare and inspect the named package

Write a request JSON next to the files it names. Relative paths resolve from this request file. Each selected file is streamed and hashed as it exists on disk. Set `digest` to `sha256:` followed by the lowercase SHA-256 of that file, without reformatting the file first. The example uses stand-in digests that you must replace.

```json
{
  "name": "Mechanical coordination package 01",
  "discipline": "mechanical",
  "model": "model.json",
  "sheets": ["A-101", "M-301"],
  "sources": [
    { "key": "architecture-plan", "revision": "R2", "name": "Architectural plan", "discipline": "architecture", "classification": "coordination", "file": "architecture-r2.pdf" },
    { "key": "mechanical-plan", "revision": "R3", "name": "Mechanical plan", "discipline": "mechanical", "classification": "coordination", "file": "mechanical-r3.pdf" }
  ],
  "references": [
    { "key": "architecture-plan", "revision": "R2", "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "page": 2 },
    { "key": "mechanical-plan", "revision": "R3", "digest": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "page": 1, "mark": "M-301" }
  ]
}
```

```sh
mutiny handoff prepare request.json --out ./mechanical-review
mutiny handoff inspect ./mechanical-review
```

Open `mechanical-review/handoff.pdf` and review the exact pages and source locations. The manifest binds the named package, discipline, model revision and snapshot, source revisions, and the merged and individual PDF bytes. Only explicit selected sheets and coordination source references are included. Internal and commercial source records, full model snapshots and source PDFs are not included. Text already printed on a selected sheet is part of the reviewed PDF, so don't include a sheet that contains information meant to stay private.

## 2. Sign the exact receipt and release it locally

Prepare an operator-reviewed `local-coordination-trust/v1` roster. Each `reviewers` entry contains a unique `id`, `name`, `publicKeyPem` (an Ed25519 public key in SPKI PEM), and `disciplines` (e.g. `["mechanical"]`). An empty list authorizes no handoff releases but can still verify a person's decision signatures. Keep the matching private key outside the review and release directories. OpenSSL can generate a key for a local test with `openssl genpkey -algorithm ED25519 -out reviewer.pem` and export the public key with `openssl pkey -in reviewer.pem -pubout -out reviewer.pub.pem`. Only place the public PEM text in the trust roster.

After reviewing, replace `<receipt>` with the complete receipt digest shown by inspect. `approve` verifies the named reviewer can approve the target discipline and that the private key corresponds to that reviewer's public key. It creates a separate approval file. An approval of one manifest cannot authorize another.

```sh
mutiny handoff approve ./mechanical-review --receipt <receipt> --trust roster.json --signer reviewer --key reviewer.pem --out approval.json
mutiny handoff release request.json --review ./mechanical-review --receipt <receipt> --trust roster.json --approval approval.json --out ./mechanical-package
```

Release rereads the model and the pinned source files and checks the precise sheet and source selection. A changed revision, altered drawing bytes, removed authority, changed reviewed PDF, or blocking issue stops before writing any package files. On success it saves the same reviewed PDFs, `manifest.json`, and the detached `approval.json` in the new local directory. Sending those bytes somewhere else is a separate action.

## 3. Record and inspect source-to-decision evidence

A ledger request uses the same `model` and `sources` fields. Instead of the package selection, it has `rounds`. Each round names an `id`, the native `questionId`, `evidence` entries of `{ "stage": "filing|query|response|revised_drawing", "ref": <source reference> }`, and `decisions` of `{ "determinationId": <native id>, "source": <same exact source reference>, "signature": <optional local signature filename> }`. Actual stage names are `filing`, `query`, `response`, and `revised_drawing`. Multiple stages can cite the same PDF, so two PDFs may form one clarification round. The ledger reports missing stages rather than inventing them.

Run the following for each decision that should have portable signature evidence. Read the resulting decision payload before signing it, and refer to the written signature file from the decision entry in your request.

```sh
mutiny handoff decision-payload ledger-request.json --round clarification-12 --decision determination-a --out decision-a.json
mutiny handoff sign-decision decision-a.json --receipt <receipt> --trust roster.json --signer reviewer --key reviewer.pem --out decision-a-signature.json
mutiny handoff ledger ledger-request.json --trust roster.json --out clarification-ledger.json
mutiny handoff inspect clarification-ledger.json --receipt <ledger-receipt>
```

The ledger links exact original source revisions, hashes, pages, marks, and native decision IDs. It retains and shows incompatible signed claims without selecting a value or changing the model. `inspect` verifies the portable ledger contents against its digest. Rerun `ledger` against the request, files, model and a reviewed roster to independently verify the signatures and values. With no roster, signature evidence is unverifiable, not approved.
