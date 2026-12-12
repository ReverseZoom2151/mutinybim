# Review the schedule basis of an EnergyPlus export

`compileModelToEpJson(model).scheduleEvidence` records, for each exported
space, where every schedule in its zone came from and what the file says.
Each row names the native space ID, the emitted zone, the consumer object and
field, and the schedule as emitted (constant value or compact fields). The
`thermal.epjson` export receipt adds counts and plain warnings. Nothing extra
is written into the epJSON itself, and nothing here runs EnergyPlus.

- **Thermostat setpoints.** A finite saved space setpoint wins over the
  compile option and the built-in fallback. The row names the exact canonical
  or legacy field chosen, and lists any saved field that could not be read. If
  no field works it says whether the input was missing or unreadable, and
  whether the compile option or the built-in value was used.
- **Gains and infiltration.** Occupant activity, internal gains and
  infiltration use the compiler's built-in design-day profiles. Their authored
  quantities do not imply an authored time profile. A consumer that is absent
  because its resolved load is zero is counted as omitted.
- **HVAC operating schedules** (`hvacMode: "auto"` or `"detailed"`). For each
  space served by modeled equipment, the row follows the zone's equipment list
  to the primary unit (through an air distribution unit to its terminal) and
  reads its `availability_schedule_name`. The source is the serving equipment
  type's `scheduleKey`, checked against the topology's `compiledScheduleNames`:
  a compiled model operating schedule, a key the model does not have (the
  equipment then runs always on, with a warning), or no key at all (always on).
  Spaces on the ideal-loads fallback have no availability schedule and no row.

Outdoor-air flow, DOAS availability and section-level coil or fan schedules
are not part of this evidence. It is not simulation output, annual operation
or a design approval.
