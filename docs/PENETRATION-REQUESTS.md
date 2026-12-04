# Coordinate a provisional penetration

A supplier can request an opening without changing the model or adding it to the approved schedule. The local drawing coordination project uses its existing openings register and decision history. It records a named host, placed equipment and named inlet, the requester's provisional size and center, an explicit placement tolerance, the sleeve and firestop owners, and who requested it, when and why.

Open synthetic sheet **Q-209, Provisional Penetration Request**, in Showcase. It illustrates the roof deck and RTU-1 return inlet. The `penetration-request` worked script drafts a separate synthetic example. `documents.penetrationRequest(ctx, input)` reads native pins and reports a provisional register row. It does not write the register.

In the local CLI:

1. Prepare an initialized CAD coordination project with the reviewed source model and drawings. Use `mutiny cad coord status project.cad.json --json` to confirm the head.
2. Save a request with the `PenetrationRequestSpec` fields documented in the script reference. Measure values use `{ "kind": "length", "value": 0.015 }` for 15 mm (stored in metres). The position is measured above the named level. Set `"lineageId": "main"` for this local workflow. Include `"pinActiveDrawing": true` to pin the active drawing and its companion, if any, as additional evidence.
3. Run `mutiny cad coord track project.cad.json --penetration request.json --json`. Review the pinned host, equipment, inlet, position, size, tolerance and owners. Use the existing `coord decide` command with the reported item version and basis only after a person reviews it.
4. `mutiny cad coord schedule project.cad.json` lists only accepted openings with current inputs. A moved or missing inlet, a changed host or equipment record, or a superseded pinned drawing removes the row. Even a move inside the requested tolerance requires review again.
5. After inspecting the changes, run `coord reopen` with the old accepted basis/version and an updated `--penetration request.json`. Previously required drawing sources must remain pinned. The item remains out of the accepted schedule until a new explicit decision. Earlier evidence and decisions are retained.

These are coordination rows, not clearance or firestop design calculations. Acceptance does not cut the host, verify a fire-rating or authorize fabrication, field work or publication.
