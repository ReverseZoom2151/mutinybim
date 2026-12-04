# Compare profile route alternatives before proposing an edit

Use the `profile-route-alternatives` example from `bim_script_reference`.
Run its default mode and approve the synthetic obstruction and review sheet.
On the saved model, run it again with `compare: true`, the exact `model_id`
and `revision`. In review mode it returns a report without creating any routes
or offering an apply action.

- The 10 m direct route is continuous but crosses the wall and is rejected.
- A shallow detour misses the requested 300 mm gap even though it does not
  intersect the wall. It is also rejected.
- The native 14 m north detour, with two fittings, passes both checks and is
  ranked first. The unsupported bend is refused by the native planner.
- Set `missing_obstacle: true` to see the otherwise clear detour become
  unknown. No option is recommended in that run.

`routes.comparePreview` runs each alternative against the same complete,
authorized saved model, with shared terminals, level, height, system and
section. It checks reciprocal connectivity, one continuous selected path and
exactly the two declared open ends. It reports quantities from the plans
(centreline, trimmed straight length and fitting count), native preview
fingerprints and evidence for the nominated obstruction IDs. Refused,
incomplete, blocked and unknown alternatives cannot rank. Verified candidates
are ranked by centreline and then fitting count. A tie has no preferred option.

The current scope is level rectangular profile paths, including registered
enclosed busway and open cable tray. Exact clearance is limited to the supported
native polyhedral bodies for those routes, plain unperforated walls and
supported unhosted single-box parts. Unavailable, reference-only and unsupported
geometry is reported as unknown. Other parts, links and the rest of the model
were not cleared by this report. For a large comparison, report selected fields
rather than dumping the entire response into the bounded script report.

The comparison is not equipment selection, a bid estimate, fabrication
approval or model-wide clearance. To use an option, create a separate ordinary
route edit, check it against the current model and have a person approve it.
Showcase sheet **M-154** illustrates the synthetic obstruction and the review
boundaries without saving any of the candidate routes.
