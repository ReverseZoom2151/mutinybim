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
