# On-site power scenario evidence

`electrical.powerScenario` is a saved-revision report for preliminary coordination. Describe PV strings, AC and DC inverter sides, storage, generators, transfer interfaces, grid and loads in the stated normal, backup or island modes. Declare links from a pinned interface drawing. A referenced link means the selected types, directions and source pointers agree. It is not approval, physical modeled connectivity, an operating sequence, or confirmation that an installation can carry a load.

Point at the named native equipment or connectors when known. A reference-only component can be audited without inventing a native part. Roof/module information names a modeled roof and a separate pinned record of its module area and conditions. Battery energy in kWh and continuous power in kW are separate typed inputs, and neither is derived from the other.

Supply a named calendar-year energy scenario with monthly production or consumption quantities and the saved source pointer. Missing, invalid or stale month values remain null, rather than being silently filled with zero. These are supplied assumptions, not simulated production, a guaranteed yield, or a commissioning result.

Run `npm run example -- power-scenario --showcase` for the worked missing-evidence example. The report makes no model edits and does not size, configure or operate equipment.
