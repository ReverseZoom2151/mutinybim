# Review and remap one mounted part between storeys

In a complete saved native model, select one unconnected wall-face part at
its type defaults. Name its existing wall and a different existing wall on
another storey. Supply a new unused part ID, a station from the destination
wall's drawn start, and the face on which the device belongs.

Use the `storey-wall-face-part-copy` worked script. The first run returns an
exact read-only review. Inspect the part and host ID map, shared type, and
destination position and rotation. Run it again with the same digest and
selection to stage the change, then use the normal approval. The authority
rechecks the model, saved revision and mapping at apply.

The new part gets a recalculated insertion on the destination finish face,
the same height above the wall base and a blank mark. No connection, circuit,
group membership, private note or instance values are cloned. Existing
service, load, annotation or active model dependencies block the copy instead
of being silently dropped. The worked script records a separate public change
note for the new work.

Missing records, stale reviews, occupied mounting stations and unsupported
wall or part configurations are refused. This is not a full clearance or
clash test, a general storey clone or a cross-model portability feature.
