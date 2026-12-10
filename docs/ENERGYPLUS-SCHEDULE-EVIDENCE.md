# Review the schedule basis of an EnergyPlus export

On the model server and script host, include `@permitzip/bim-pack-thermal`
in `MUTINYBIM_OPT_IN_ADDONS`. Open a saved native model with the **Thermal &
Energy** add-on pinned, then run `energyplus-schedule-export` from the script
reference. This is a read-only export through the existing core script tools.
The file receipt reports counts for missing saved setpoints, unusable inputs,
and built-in gains or infiltration profiles. It does not run EnergyPlus.

For an exact audit, `compileModelToEpJson(model).scheduleEvidence` records the
native space ID, emitted zone, and consumer object and field for each binding.
It identifies the referenced schedule by object type and name and retains its
constant or compact entries exactly as emitted. A consumer that is absent
because its resolved load is zero is counted as omitted, not as a missing
temperature or as successful evidence for a profile.

- A finite, saved space setpoint wins over the compile option and built-in
  fallback. The record names the exact canonical or legacy field chosen and
  separately lists any unreadable saved candidate field. If no candidate
  works, it distinguishes missing input from an unreadable input and names the
  global option or built-in basis used.
- Occupant activity, internal gains, infiltration and thermostat control use
  the compiler's built-in schedules. Their authored load quantities do not
  imply an authored time profile. Outdoor-air flow and HVAC topology are not
  part of this schedule evidence.
- The raw epJSON carries no added metadata. Exact binding evidence is returned
  separately and can be verified against the file digest and actual consumer
  references. It is not simulation output, annual operations or a design
  approval.
