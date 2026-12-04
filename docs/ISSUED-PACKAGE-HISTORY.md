# Keep and reopen an issued package

The local history binds the approved handoff PDF and exact page files to the independent review of that same PDF. An index records the model revision, cited source revisions and locations, the reviewer roles and review scope, and which groups the issuer selected for this distribution. It never sends a document or grants anyone access.

## Review then record

1. Use [the handoff workflow](COORDINATION-HANDOFF.md) to prepare, approve and release a sheet selection. Retain the output directory and its receipt.
2. Use [original verification](ORIGINAL-VERIFICATION.md) on that released `handoff.pdf`. Retain the original packet, author signature, independent report and verifier signature, along with both receipts. The discipline and model in the original must match the handoff.
3. Make an empty local archive directory. Write a request like the following with your exact three receipt digests. Paths are relative to the request file unless you give absolute paths.

```json
{
  "scope": {
    "series": "demo-building",
    "issueName": "Drawing review A",
    "issuer": "local-issuer-id",
    "distribution": {
      "purpose": "Coordination",
      "recipientGroups": ["Project reviewers"]
    }
  },
  "handoff": "./released-A",
  "packageReceipt": "<handoff receipt>",
  "packet": "./original-A",
  "originalReceipt": "<original receipt>",
  "author": "./author-A.json",
  "review": "./independent-review-A",
  "reportReceipt": "<report receipt>",
  "verifier": "./verifier-A.json"
}
```

```text
mutiny handoff history preview request-A.json --archive history --trust roster.json
mutiny handoff history record request-A.json --archive history --trust roster.json --receipt <reviewed issue receipt> --key issuer.pem
mutiny handoff history list history --trust roster.json
mutiny handoff history open history --trust roster.json --slot 0001 --receipt <reviewed issue receipt>
```

Preview verifies the input package and evidence without writing files. Read the resulting index, including its scope and paths, before recording its digest. Record rechecks the digest and uses the reviewed roster to sign the index with a key already authorized for that discipline. It saves the complete package to the next numbered slot, without modifying an older slot. Private keys are never copied. Use a protected local archive directory and keep the verified public-key roster independently.

To supersede an issue, prepare, release and independently verify the new PDF. Set `scope.supersedes` to an object with the highest slot and its exact previous issue receipt, for example `{"slot":"0001","receipt":"sha256:…"}`. Give the new issue a distinct name. Review the new scope and digest before recording. An earlier original cannot serve as the successor's evidence.

## What reopening proves

List checks the signed index sequence. Open checks the requested slot's index and issuer, original and reviewer signatures, source pins, original and report, and each archived file's bytes. Reopening does not use or trust current project files. A verified successor adds an onward pointer without changing the historical index. A broken successor does not invalidate the earlier issue's own files.

The source drawings remain exact citations, including revision and SHA-256. The archive does not copy unissued source documents or the full model. Trust is the public-key roster you explicitly select, not a seal or hosted entitlements. Distribution is the reviewed scope, not a delivery receipt. Retain the issue receipt outside the archive to detect replacement or deletion. A local archive alone cannot prove that nobody removed its most recent slot. The local path reads up to 256 slots, with no more than 24 MiB per file or 64 MiB per issue. Original verification itself limits its files to 20 MiB.

Use Showcase G-053 or `bim_script_reference({ example: "issued-package-history" })` for the synthetic planning flow. The script previews issue scope and can draw an unissued review sheet. Sealed files and signatures are verified by the local CLI, never faked by the script.

For an accepted source drawing change, use the [reviewed drawing revision issue workflow](REVISION-ISSUE.md) to bind exact dispositions and the changed sheet index into this same local process.
