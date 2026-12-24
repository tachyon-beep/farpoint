# Proposal

## Why

There is no standard way to run many models on the same scenarios, or to say whether a difference is real. In the pilot the small model's scores on one mission ranged from 0 to 100, so single runs mislead.

## What Changes

- Suite files that list scenarios, levels, seeds and settings, with separate development and held-out seeds.
- A runner that plays a suite in parallel with an API model, any agent program started by a command, or agents connected from outside.
- Resumable runs with limits on calls, tokens and cost.
- Reports with intervals, paired comparisons, the smallest detectable difference, and automatic causes of failure.
- A calibration run with the models available here, and its results, including disappointing ones.
- Viewer support for scenarios, directives, telemetry and team readiness.

## Capabilities

### New Capabilities
- `benchmarking`: suites, episode running, statistics and failure analysis

### Modified Capabilities
- `mission-viewer`: display of scenarios, directives, instruments and team state

## Impact

New `src/bench/`, reuse of `src/eval/runner.ts`, new CLI commands under `bench`, `bench/` for suites, protocol and results, additions in `viewer/`. No new dependencies. Depends on the three other changes.
