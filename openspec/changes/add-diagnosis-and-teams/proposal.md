# Proposal

## Why

Today the simulator names the broken part and its fault, so nothing needs to be worked out. Every team member can also see everything, so a team has no reason to talk. Both hide abilities worth measuring.

## What Changes

- An `expert` realism setting, in which faults show up as symptoms in instrument readings. Several faults can cause the same symptom, and an instrument itself can be wrong.
- Tests narrow down the cause, at a cost in time, charge or crew work. A wrong repair wastes the attempt.
- The `stricken` family: a ship that fails in mid-flight.
- Divided team sessions, in which each role sees only its own instruments and briefing, and access is tied to a token.
- Time in a divided session moves only when every member is ready, or the director orders it.
- The `convoy` family: two ships with overlapping critical moments.

## Capabilities

### New Capabilities
- `fault-diagnosis`: symptoms, tests, repairs and faulty instruments
- `team-operations`: divided information, access and the shared clock

### Modified Capabilities
- `hazards`: a third realism setting
- `crew-systems`: repairs in expert mode need the right cause
- `mcp-server`: what team members see in a divided session

## Impact

`src/core/hazards.ts`, new `src/core/{faults,instruments}.ts`, `src/core/telemetry.ts`, `src/server/{session,views,http}.ts`, tools for telemetry and tests, guide, two families in `src/scenarios/`. `realistic` keeps named faults. Depends on both earlier changes.
