# Proposal

## Why

Two callers who give the same commands at the same times can get different results, only because one checks in more often. That makes the simulator unfair as a test. One cause is a regression that breaks engines in realistic mode today.

## What Changes

- Fix ignition counting, so `advance` never consumes an engine start.
- Make the final state independent of how waiting is divided between `advance` calls.
- Key failures, resets and repairs by mission, seed, launch and position in the design, not by the part's name. **BREAKING**: realistic outcomes change for existing seeds.
- Fix `attitude: node` in flight programs, and the crash on malformed designs.
- A dead probe core no longer gives control. Vessels need a spare core or crew.
- Warn when a throttle expression would restart an engine repeatedly.
- Announce when an objective is out of reach, for objectives that declare such a condition.
- Include the star system in the state hash.
- Split the 660-line tool file by subject and format the source to one line width.

## Capabilities

### New Capabilities
- `time-stepping`: how simulated time advances and what callers may rely on

### Modified Capabilities
- `hazards`: failure keys, ignition accounting, loss of control
- `guidance-control`: node attitude in programs, restart warning
- `mcp-server`: notice of unreachable objectives, design errors

## Impact

`src/core/{sim,guidance,hazards,telemetry,design,program}.ts`, `src/server/tools.ts` (becomes a directory), `src/missions/score.ts`. Old logs no longer replay to the same hash, so the log version rises and `replay` refuses older versions clearly.
