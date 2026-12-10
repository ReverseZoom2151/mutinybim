# Selection at overlapping model objects

In the live model viewer, the **Rooms**, **Locked**, and **Links** controls decide which objects can be clicked. An unselectable hit does not consume the click. Turning on selection of locked objects lets you inspect them, but does not unlock editing. A picked reference opens linked properties and is not an authored selection or an edit target.

When eligible solid objects meet the ray at different depths, the closer normally wins. Receded links keep the existing rule that an eligible native pick takes precedence. An exact native/link depth tie stays native; exact ties between links use their stable link IDs. In plan, the native part of the order uses the same tie rule as the overlap stack. Link markers keep their existing near-depth preference when linked selection is enabled.

Try the Showcase **Overlapping pick review** plan. Both crossing walls can be cycled with **Tab** and **Shift+Tab**. Pin one of the walls and turn off **Locked** selection. Clicking the crossing selects the eligible wall. Then turn **Locked** on to inspect the pinned wall without changing its lock. With an already visible model link, turning **Links** off makes it ineligible for selection without hiding it.

This applies to click selection in the live plan/3D viewport. Tab remains an authored plan stack. The `plan-picks` scripting example reads the saved authored plan geometry; it does not depend on editor toggles, linked geometry, or camera state. Drafting snap, zoom anchoring and placement keep their own geometry rules.
