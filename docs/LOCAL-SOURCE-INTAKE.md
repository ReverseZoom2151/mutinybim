# Local source mounts and reversible aliases

Use the local `mutiny source` command to review a renamed or offline source before a copy or logical link. It reads only the manually declared roots and files. It does not fetch, scan other folders, change permissions, or rename or write to an original. `documents.reviewSourceIntake` shapes already observed host evidence without filesystem access. See the `source-intake-review` worked example or the unissued Showcase G-708 sheet.

## Set up the private manifest

Create a separate local directory you control for receipts and immutable copies. Keep it outside every source root and out of shared folders and Git. The command uses the user's current filesystem permissions. It does not configure an ACL. In a project made from a template, choose opaque project and mount IDs and supply fresh roots and pins. The template does not supply these values.

Prefix each relative file path with its declared root, with forward slashes. Roots and the private store can be relative to the manifest. Each pin needs the 64 lowercase digits of the SHA-256 from the expected original bytes. Establish the sentinel separately from a known good source. Do not copy the candidate's hash into the expected field just to make a renamed share match.

```json
{
  "projectId": "sample-project",
  "store": "./local-private",
  "mounts": [{
    "id": "survey",
    "sentinel": { "path": "source-identity.txt", "sha256": "<verified-sentinel-sha256>" },
    "candidates": [
      { "id": "old-root", "root": "./survey-old" },
      { "id": "possible-new-root", "root": "./survey-relocated", "readOnly": true }
    ],
    "files": [
      { "id": "base", "path": "Original base.dxf", "sha256": "<verified-file-sha256>" }
    ]
  }],
  "requests": [
    { "id": "base-copy", "mountId": "survey", "fileId": "base", "destination": "Review/Base.dxf", "transfer": "copy" }
  ]
}
```

The sample digests are placeholders. `health` distinguishes a disconnected root, denied access, a missing pinned file under a reachable root, wrong bytes, an exact read-only or writable root, and multiple exact candidates. When the local read limit prevents a complete inventory, it reports Not checked; a candidate it has not verified cannot be ruled out. It does not prefer writable over read-only, pick among multiple candidates, or silently change an established mount's sentinel.

## Review, approve and reverse

```sh
mutiny source health source-intake.json
mutiny source preview source-intake.json
mutiny source apply source-intake.json --approve-digest sha256:<preview-digest>
mutiny source history source-intake.json
mutiny source verify source-intake.json --alias Review/Base.dxf
mutiny source undo-preview source-intake.json --receipt sha256:<apply-receipt>
mutiny source undo source-intake.json --receipt sha256:<apply-receipt> --approve-digest sha256:<undo-preview-digest>
```

A preview writes nothing. It reports conflicting destinations individually, including aliases equal across case or Unicode spelling and aliases that overlap as file and parent. A partial batch applies only ready rows. Any changed source pin, scope or approval history invalidates the old digest. When a root is successfully rechecked, apply can record that binding independently of blocked alias rows.

An alias is a logical project destination, not an operating-system symlink or an exported file. A copy stores the reviewed bytes once under their SHA-256 in `objects/`. A link records the logical source and pin, and verify checks them against the exact currently bound root. The private receipt retains the original name and physical source evidence. Preview, history and verify do not list those paths. The actual object or receipt stays local and is not shared or issued.

The current manifest grants source access for each command. Removing the candidate or its pinned path withdraws that access on the next invocation. A historical receipt cannot authorize a probe. Link verification returns `denied` on withdrawal or permission refusal and `stale` for changed pinned bytes. Private copies remain independently verifiable. An empty candidate list or a permission refusal blocks automatic selection, including when another candidate matches. Review a new manifest to authorize a replacement root. Another operator's recorded binding change invalidates all pending approval digests, even if the earlier source bytes are restored.

Undo appends a receipt withdrawing aliases still owned by that original apply receipt. It leaves the binding, old receipts, copies and originals untouched. To change the binding, declare another root under the same logical source, verify the same sentinel and expected file hashes, then review and apply the new plan. The store is append-only from the command, not a signed log or hosted access-control mechanism.

Local bounds are 1 MiB per manifest, 64 MiB per pinned input file, and 256 MiB of unique copied bytes per batch. Health, preview and apply share a per-command review limit of 512 MiB and 2,048 content-read attempts across the manifest, receipts and source inventory. Apply counts its second read of every approved pin and reserves readback for possible existing copies before writing. An incomplete review reports Not checked, exits nonzero and has no approval digest. If an apply exceeds the limit, nothing is recorded. Review a smaller batch instead. Receipt publishing requires a local filesystem that supports hard links for atomic create-without-replace. If publishing a receipt loses a concurrent race, immutable copy objects may already exist, but no aliases are created by the failed operation.
