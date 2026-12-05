# Review one field on a selection

`building.bulkParameterReview` reviews one registered instance value for up to 64 exact model record IDs. Supply a typed value, or `null` to clear just that instance's override. The report distinguishes already-set, unavailable, incompatible, refused and eligible rows. A result without a command changes nothing.

Read the complete saved model before reviewing so the check can see locks, types and other dependencies. If you have a saved model and revision from a previous selection, supply it as `expected`. A changed revision needs a new review. A script can report the result with no edit. An author may then preview the returned command through the usual script approval flow. It is not approval on its own.

The helper only accepts fields registered for the actual class and written by the kernel's instance-value command. It checks each eligible element and the combined edit with the native command engine. It does not generate an edit if unrelated records or stored fields would change. This does not edit types, phase settings, or geometry commands, and it does not add a bulk editor screen.

Run the worked example using `npm run example -- bulk-parameter-review --showcase`.
