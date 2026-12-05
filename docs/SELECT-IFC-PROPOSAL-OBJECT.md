# Select an imported object in its proposal

When a linked IFC finishes importing as a proposal, open **Inspect IFC objects**. Search or filter the reported sample and open a converted row. Choose **Select in proposal** to switch to the proposed branch and select its exact native record in 3D.

A record must be available in the branch the model server confirms. Its native ID, IFC GlobalId and pinned source version must all match the receipt. The action does not substitute a similarly named object from Main, another branch, another source version, or a nearby linked object. Deleted and unread records cannot be selected, and the normal selection filters still apply.

Rows that stayed linked or could not be read keep their status and explanation. They do not get a native selection action. This navigation does not edit the proposal, Main or the linked model, and does not grant access to either the proposed branch or the source IFC.
