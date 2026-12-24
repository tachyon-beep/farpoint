# Proposal

## Why

The fixed missions can be solved with money and time to spare, so strong models all score near 100. Generated scenarios with adjustable pressure, open-ended scores and changing requirements can spread models apart, and they cannot be memorised.

## What Changes

- A scenario engine: each scenario is generated from a family, a level (1 to 5) and a seed.
- Four families here: `tanker`, `castaways`, `prospector`, `shield`. Two more follow in `add-diagnosis-and-teams`.
- Limits derived from what a scripted witness needs on that very instance, tightening by level.
- Scores that keep rising with better results instead of stopping at a threshold.
- Directives: requirements that change during the mission, such as cut funds, a second distress call or an ill crew member.
- Shifted worlds, a separate setting: other planets and moons differ in mass and orbit, so numbers must be worked out, not recalled.
- The 24 existing missions stay as a training ladder, with difficulty labels corrected.

## Capabilities

### New Capabilities
- `scenario-generation`: families, levels, feasibility and directives

### Modified Capabilities
- `mission-evaluation`: open-ended scoring and scenario identity in reports
- `celestial-mechanics`: masses and orbits may differ in shifted worlds

## Impact

New `src/scenarios/`, changes to `src/missions/score.ts`, `src/core/bodies.ts`, `src/server/guide.ts` (figures computed from the current world), `src/eval/reference.ts` (witnesses), CLI and `start_mission`. Depends on `stabilise-simulation-core`.
