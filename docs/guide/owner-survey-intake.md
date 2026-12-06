# Review owner survey and CAD intake

Use the `owner-survey-intake` script example for a synthetic headwall-style
handoff. Its first run proposes a native marker and benchmark. Run it again
against the saved model to review the supplied survey declarations without
editing anything.

- Name the exact source ID, revision and prefixed content digest. An optional
  prior source names a separate revision of that same asset. Preserve the
  originals. The script does not read their bytes.
- Declare the purpose and the proposed recipient group. An owner consent
  record only matches that exact source, purpose and group. A record for one
  recipient never authorizes another, and a match does not grant access.
- Specify the source projected CRS and horizontal datum separately from the
  vertical datum. Specify units per axis. US survey feet are not
  international feet. Matching drawing numbers are not a datum match.
- Cite known saved benchmarks or unhosted native part insertion points.
  Supply a measured coordinate and explicit tolerance for an axis. A placed
  part is checked at its insertion point, not at an unsurveyed inlet, wall
  face or corner. Planned parts, hosted/mounted positions, non-unit grid
  factors on parts and unread levels do not yield a verified coordinate.
- Supply survey and engineering observations separately. An observation can
  be pending, observed or reviewed. Observed and reviewed records bind the
  review basis returned by this check. Changes to the source, intended
  recipient or used surveyed/model coordinates require those records again.
  Internal record references are not copied into the review summary.

Before using a real file, check the permitted disclosure in the existing
project workflow. An authorized host can call
`reviewOwnerSurveyIntakeWithSource` to re-open the exact source version and
check its digest against the disclosed layout. A document whose digest matches
does not validate the contents or anyone's consent. The team still confirms
the datum declarations. This report distinguishes documentary gaps
and coordinate differences. It does not import point clouds, transform between
different datums, verify consent, certify a survey, or say a project is feasible.
