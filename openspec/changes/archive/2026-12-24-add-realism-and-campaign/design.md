## Context

The first version is deterministic and turn-based, and its results must not depend on how a caller splits time. New hazards have to keep both properties.

## Goals / Non-Goals

**Goals:** breadth of interacting systems; every hazard has a warning, a mitigation and a cost; classic scores stay comparable.
**Non-Goals:** deep modelling of any single hazard.

## Decisions

**Hazards are drawn from hashes, not from a running random stream.** Each part's fate is fixed at launch from seed, launch number and part id, and expressed as a trigger time or burn duration. Weather and flares are functions of seed and time. Step size and call pattern therefore cannot change outcomes, and rehearsals can hide them.

**Faults are symptoms first.** Most raise an anomaly event; leaks are only visible in the numbers until serious. The latent schedule is never exposed by tools.

**Commands to distant uncrewed craft are queued.** They run on arrival through the same tool code, so one implementation serves both cases.

**An asteroid is a vessel with one inert part.** Docking, burns, prediction and collision then work on it unchanged.

**The campaign is a mission.** Contracts are data with a small set of checkers; rewards adjust the existing budget. Scoring uses ordinary objectives.

**Rehearsal clones the world with hazards removed.** It gives planning help without revealing the future, and is limited per mission.

## Risks / Trade-offs

- Compounding hazards may make missions unfair -> each forced hazard set has a scripted solution; warnings precede lethal limits.
- More tools may crowd the context -> hazards reuse existing tools where possible.
