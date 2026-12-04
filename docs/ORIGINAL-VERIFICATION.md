# Preserve and independently verify an original

This local workflow preserves the exact selected file bytes and a reviewed scope. It records an author signature and a different verifier's signature using the existing local coordination Ed25519 roster. Each detached signature uses the native sign-off chain format. No command adds a seal to a document or grants anyone access, changes an issue, publishes an artifact, or sends a message.

Start with a local request. Use a digest of the entire original file and its byte count, then define the exact project, model, document revision, discipline and scope. Replace the illustrative digest and count.

```json
{
  "projectId": "synthetic-project",
  "modelId": "synthetic-model",
  "documentId": "synthetic-review-note",
  "revision": "R1",
  "discipline": "mechanical",
  "scope": "Review only the selected synthetic design note.",
  "originalFile": "synthetic-original.pdf",
  "original": { "digest": "sha256:0000000000000000000000000000000000000000000000000000000000000000", "bytes": 3900 }
}
```

The packet copies the original byte-for-byte as `original.bin`; its filename is fixed so the source name or path need not be shared. Retain its exact receipt out of band. The operator-reviewed roster and matching private keys are as described in the coordination handoff guide. Choose separate author and verifier people whose keys record the intended discipline.

```sh
mutiny verification prepare request.json --out packet
mutiny verification author packet --receipt <original-digest> --trust roster.json --signer author --key author.pem --out author-step.json
mutiny verification report packet --receipt <original-digest> --trust roster.json --author author-step.json --reviewer verifier --report review-report.pdf --report-digest <report-file-digest> --out review
mutiny verification inspect packet --receipt <original-digest> --trust roster.json --author author-step.json --review review --report-receipt <review-digest>
```

The report is copied unchanged as `report.bin` and tied to the exact original and author signature. The inspection returns `report_recorded_not_signed` at this stage. It never uses the report's text as proof of signer identity.

After the independent person reads the exact original and report, they can sign the scoped verification. The final inspection verifies both detached signatures in order against the local roster.

```sh
mutiny verification verify packet --receipt <original-digest> --trust roster.json --author author-step.json --review review --report-receipt <review-digest> --signer verifier --key verifier.pem --out verifier-step.json
mutiny verification inspect packet --receipt <original-digest> --trust roster.json --author author-step.json --review review --report-receipt <review-digest> --verifier verifier-step.json --current request.json
```

With no current request, a positive verification is archival only. A different selected original or revision produces `verified_archived_not_current` and exits with code 1. Old signatures stay attached to their own original. This does not discover the current file on a server, verify a PDF's embedded signature, prove a licence, determine independence beyond separate roster people/keys, or assess the technical accuracy of the review.

G-027 in Showcase and the `original-verification` script demonstrate the sequence with synthetic pins. The script plans only and never signs.
