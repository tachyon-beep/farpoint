# Design

## Context

See `openspec/roadmap.md` for the measurements. `Sim.advance` limits each step by the caller's end time. It closes every call with bookkeeping: `slow()`, `settleRail(v, true)`, objective checks, and local counters that restart at zero. Cached trajectories in `Sim.rails` also influence results, and `reset()` clears them after refused calls.

A throwaway version of decisions 1 and 2 raised identical final states from 0 to 22 of 44 runs. It left `until` conditions and cache resets untouched, and most remaining differences trace to those.

## Goals / Non-Goals

**Goals:** exact equality, tested by hash and event list.

**Non-Goals:** a new integrator, equality across Node versions, new vessel identity.

## Decisions

**1. Keep natural steps and treat the caller's end as an observation.** The loop plans each step from the state alone. If the caller's end falls inside a step, the state before it is kept as an *anchor*. The next `advance` returns to the anchor and flies the full step.
- *Alternative, a fixed time grid:* simpler for powered flight, but coasts last hours and commands fall between grid points.
- *Alternative, rounding the end up to the next step:* a coast step can be an hour, so callers could not stop where they ask.

**2. An observation only projects.** It moves the vessels to the requested time. It runs no slow updates and no objective checks, and it reports no events. Those happen only when a natural step completes, or when a command makes the observed instant real. Otherwise a caller could be told "objective complete" and later have it withdrawn.

**3. The anchor holds everything that matters.** That is the universe, cached trajectories, the time since the last slow update, and whether guidance has already run in this step. It is restored in place, because the tools keep references to the state across `advance`.

**4. Only real changes discard the anchor.** Each tool declares whether it changes the flight. Refused calls, messages, polls, lists and design checks do not. A refused call restores the state and its caches exactly.

**5. Conditions and samples observe.** They are evaluated on projected positions at instants fixed by the natural step, and a crossing is narrowed down within that step's own interval. The answer then does not depend on where the caller's end falls.

**6. Failure keys use part type and order**, meaning the n-th part of that type in the design, plus the mission id. Resets and repairs use the same key. Adding an engine shifts which later engine fails, which is acceptable.

**7. Out-of-reach conditions are declared per objective** as an optional function beside `check`. Proving impossibility in general is not attempted.

**8. Repair first, format second, split third, then change.** The ignition repair comes first and alone, because the present version is wrong. Formatting uses `npx` without adding a dependency. The tool split only moves code.

## Risks / Trade-offs

- [The anchor copy slows short calls; a copy costs about 0.08 ms against 0.24 ms for a call] → Reuse the copy that `Session.call` already makes, and accept up to 0.5 ms per short call in total.
- [A command at an observed instant differs from one at a natural step] → That is correct, since the command is a real event. Both runs of a comparison give it at the same time.
- [Scripts tuned to old behaviour fail] → Fix the script, never the threshold, unless the threshold is shown to be wrong.
