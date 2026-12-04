# Native equipment interface evidence

Use `equipment.reviewSubsystem` to compare already-authored equipment and
connections with an explicit recipe. The script kit reports native part type,
mount, yaw, insertion height, level and service zone. Each observed port shows
its world position, direction, declared section size and shape, service and
saved link. A rectangular port with an authored width axis also reports that
axis in the model frame. The report does not supply an installation tolerance for that axis. Different levels are compared in the same model
datum.

Geometry and continuity are separate:

- **Verified geometry, unjoined.** Two ports face and pass the native section compatibility checks, but the model does
  not connect them. A report never creates a join.
- **Verified geometry, reciprocal.** The model stores both ends of the explicit
  join or every join along the specified native path.
- **Incompatible geometry.** A wrong section, service or pose cannot pass
  because links happen to exist. An unresolved frame, connector or profile
  cannot establish a fit.
- **Nonreciprocal or missing.** A broken link is distinct from an absent
  authored path. The review does not search for alternative routes.

Run `npm run example -- native-equipment-interface` for two synthetic mounts
on different native levels, an intentionally incompatible profile and a route
that was never supplied. The example reports both before and after an explicit
`join_parts` command. Run `native-subsystem-layout` for three existing
routes, including a mechanical path with a fitting. See sheet `G-058` in
Showcase. Real equipment selection, ratings, sizing and fitting design remain
outside the review.
