# What the IFC import receipt checks

Open the proposal's **Inspect IFC objects** list and choose a converted object. Conversion means the object has an editable record. It doesn't establish that the object is unchanged.

- **IFC class mapping** compares the source occurrence's IFC entity to the actual landed record's registered IFC mapping. A matching mapping is not a second IFC export or proof of subtype, property or class-equivalence across tools.
- **Building storey** compares one explicit source containment relationship to an exact source-storey reference carried by the proposal's level. A level selected only by name or height doesn't prove the original link was retained. Missing, indirect, or ambiguous source containment stays unread. It isn't inferred from the object's height.
- **Distribution system** compares one directly assigned IFC system to the landed system of a native run or fitting. The run and system must both carry the same pinned source version. More than one assignment, duplicates, and missing relationships stay unread, even if the converter could choose a system. This says nothing about ports, physical joins, or an entire network.
- **Slab bottom and thickness** compare one directly read horizontal polygonal or rectangular body to the native slab's level and thickness. They don't attest the footprint, sloped or composite bodies, openings, mapped shapes, or other products' placement.
- **Registered boolean fields** are checked only when the importer names the source property and there is a matching native instance field. A type's default isn't assumed to be carried on the instance.

The relationship and body measurements are separate. A slab can keep its depth and assigned storey but move vertically because the proposed slab's top is on the native level. **Changed**, **Unread**, and **Not carried** are distinct from **Preserved**. The report remains a bounded sample of object receipts, not an all-file fidelity claim.
