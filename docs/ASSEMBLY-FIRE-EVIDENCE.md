# Assembly fire evidence

`checks.assemblyFireEvidence` reports a coordination matrix on a saved revision without making edits, specifying an assembly or accepting an engineering decision. Supply the precise modeled participants, types and saved underlay pointers for each wall, roof, penetration, glazing, structural-protection and assembly-join row under review.

The report keeps the project's stated requirement, the assembly's declaration, any model resistance value, and the supporting evidence separate. A model value says what is written on an instance or its type, not what the assembly achieves. Resistance carries a duration and named test criteria. Reaction to fire carries an exact class and named classification system. Different criteria or classifications require a reviewer. The report does not apply equivalence tables.

Both the written requirement and the exact assembly evidence can be pinned to saved SHA-256 source references. An unavailable or stale pin, or a component listing with no whole-assembly evidence, leaves the row unverified. A row marked ready for review has entries to review, not a pass, approved rating or compliance determination. Comparing the stored pin does not open or certify a document.

Run `npm run example -- fire-evidence --showcase` for the worked missing-evidence example.
