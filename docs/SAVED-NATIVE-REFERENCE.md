# Review an exact native reference on the same host

A destination model does not grant access to another model. A signed-in
person must already be able to read both the destination copy and the source
copy. The hosted app checks both on each request and again before returning
data. Having only the source Model Main does not grant access to a named-only
copy.

Use the hosted read-only `POST /api/hosted/native-reference` with these JSON
fields:

- `destinationModelId` and `sourceModelId`, exact same-host model or copy IDs
- `versionId` and `revision`, one named saved version on the source
- `elementIds`, one to eight distinct selected native wall IDs
- `expectedDigest`, optional on the first read and useful to verify a repeat

The receipt contains selected fixed wall axes in the source's local
millimetres, their height and thickness, and a digest over this projection
and both model IDs. Unsupported or absent objects have unavailable rows. No
full record, names, notes, relationships, grants, or source history are
returned. A working copy supplies only versions on its own side of its fork,
not the parent's history.

If the saved source head advances, the receipt says `newer_saved_head`.
The original named version, geometry and digest do not advance. Source or
destination access loss and an unavailable exact pin return the same
unavailable response. Existing issued files follow their own access path.

This endpoint does not attach a reference to a model, re-register coordinates,
refresh it, or authorize export. The client can retain the exact reference
descriptor and digest for a later explicit read.


## Save a reference selection

Use POST /api/hosted/native-attachments in the same authenticated session.
After reviewing the native-reference response, send an object with action
`attach` and a `selection` containing the original request and the returned
digest in `expectedDigest`. Only fully supported rows can be attached.
A successful response adds an immutable `attachmentId`. Store that ID
alongside the destination model ID.

Send `action` set to `reopen`, `destinationModelId` and `attachmentId`
to recheck both copies and load the old version. For `repin`, also send
the new `versionId`, `revision` and `expectedDigest` after reviewing the
same selection at that version. This produces a separate pin. The original
remains addressable under its original permissions.

Writes require edit rights on the destination. Each read requires current
access to both copies. Revocation prevents further reads through that grant.
The host stores only the exact selector and digest under native-reference-pins
in its data directory. No geometry, notes, history, tokens or access grants
are saved there. The identifier is a lookup key and grants no export rights.

## Private prepared GLB

`POST /api/hosted/native-mesh-release` prepares one local GLB from two owned
saved selections on this host. A view or edit grant is not export authority.
The signed-in recipient must own both root models and be the creator of any
selected named copy. The app checks both admissions before reading the
snapshots, after reading them, and before returning a result. There is no
public URL, recipient list, or entry in the shared Files register.

Send `destination` and `linked`, each with `sourceModelId`, `versionId`,
`revision`, and one to eight distinct selected `elementIds`. Include
`reviewedOn` as a calendar date and `registration` with the confirmed
`coordinateSetupId`, `translationMm` and `rotationDeg` for the linked copy.
The destination has the identity transform. The first call previews the
selection as a receipt with its bounds and digests. Repeat the exact request
with the receipt's `digest` as `expectedDigest` to download the freshly
prepared bytes. A different scope or different prepared bytes requires a new
preview. The download's SHA-256 is the preview's `meshDigest`.

Only supported native walls are included. An unsupported or unprovable row,
missing history, or denied source refuses the whole output. No model or file
is saved, and nothing in a newer source revision is implicitly included.
Cross-owner release grants, hosted attachments, other element families,
format parity, and distribution of retained artifacts are separate work.

