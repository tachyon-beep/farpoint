# Design

## Context

Missions are objects with `setup`, boolean `objectives` and constants for budget and par. Reference scripts in `src/eval/reference.ts` fly launch, transfer, docking and landing. Some helpers read the simulator state directly, and most use full assist.

## Goals / Non-Goals

**Goals:** families share one engine for levels, limits, directives and scoring.

**Non-Goals:** proving a scenario optimal, guarantees under random hazards, generated story text.

## Decisions

**1. Families**

| Family | Measured quantity | What it tests | Change |
|---|---|---|---|
| tanker | propellant delivered to a depot for fixed funds | vehicle optimisation, reuse | this one |
| castaways | people home, weighted by their health on return | triage, scheduling | this one |
| prospector | science returned under a mass limit | choosing among destinations | this one |
| shield | miss distance of an asteroid of uncertain mass | acting under uncertainty | this one |
| stricken | crew health, ship value and margin after a mid-flight failure | diagnosis, improvisation | next |
| convoy | cargo landed by two ships with overlapping windows | parallel work, teams | next |

**2. Limits come from the witness, per instance.**
- Funds are the witness's highest outstanding spending, not its net cost. `launch` checks outstanding spending, and the two differed by about 13% in two references.
- Level factors on funds and time: 2.0, 1.6, 1.35, 1.2, 1.1. Directives that cut funds or time are included when the witness is checked.
- After setting the limits the witness flies again under them, because planners read the deadline. That second run is the feasibility check.
- Runs took 0.4 to 2.8 s in the sample timed, so instances are checked on creation and cached. No table is shipped.

**3. The witness must be plain and honest.** It sees only tool replies, so helpers that read the state are rewritten first. It may use full assist whatever the player's level. The report states this, so a manual player's 60 is not read as equal effort.

**4. Bounds are stated per family** and must lie at least 1.3 times above the witness. Where a natural maximum exists it is used and the scale is linear: everyone saved, all cargo landed on the spot. Otherwise (`tanker`, `prospector`, `shield`) the bound is a fixed multiple of the witness result and the scale goes by ratio, so every further doubling earns the same.
- The first multiples (2 to 2.5) were far too low: in blind flights a strong model reached 4 to 110 times the witness and hit 100 everywhere. The multiples are now 10, 25 and 150, the levels put more people and ships under tighter limits, and distance from the landing area counts by halves.
- The design search first planned for `tanker` was dropped: a second optimiser to maintain, for a scale no more meaningful.
- *Alternative, rank against the best known run:* the scale would move whenever a better run appears.

**5. Directives are data.** Each has a trigger, a message and one of six effects: change funds, deadline, target, crew health, pad availability, or add an objective. `blind()` removes pending ones from rehearsals and forecasts, as it does for flares.

**6. Shifted worlds are a setting, not a level.** Level then means one thing. The home planet stays the same, so launch vehicles remain valid. Other bodies change by up to 15% in mass and 10% in orbit size. The guide's fixed delta-v list becomes computed.

## Risks / Trade-offs

- [Level 5 is still easy, because the witness is plain] → Gate C measures this. Retuning may lower the factors below 1.0 only if a better witness exists.
- [Witnesses are much scripting work] → A family without a working witness is dropped, not shipped unverified.
- [Hazards make a feasible instance unlucky] → Compare models on the same instances and average over seeds.
