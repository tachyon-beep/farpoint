# Design

## Context

`src/eval/runner.ts` plays one mission with an API model or team and has been tested only against stand-in endpoints. The planning pilot was run by hand: one server per episode, a wrapper command, and agents told not to read the source. That worked and needed no keys.

## Goals / Non-Goals

**Goals:** a trustworthy small benchmark that runs locally.

**Non-Goals:** a hosted leaderboard, sandboxing hostile agents, ranking vendors we cannot reach.

## Decisions

**1. One episode, one server process, one directory.** Episodes are isolated and parallel. The directory holds the log, connection details and result. Running agents from a copy without source or logs removes the temptation that contaminated one earlier playtest.

**2. Three kinds of participant share one interface.** API (existing chat loop), command (a template with placeholders for the MCP address and prompt), and external (the harness waits for the mission to finish).

**3. Statistics.** The unit is one instance, and each has its own seed, because planets, winds and flares follow the seed. Repeats are averaged within an instance. The primary endpoint is the mean paired difference in normalised score after crew losses, with families weighted equally. Its interval is a t interval stratified by family. The planned bootstrap was dropped: in the review's simulation it covered only about 91% with 6 instances per family. Everything else is labelled secondary. Results speak about these families, not all possible missions.

**4. Size.** No paired data exists yet. The table assumes a standard deviation of 40 points for paired differences, borrowed from the small model's own spread.

| Paired instances | Detectable difference (80% power) |
|---|---|
| 24 | about 23 points |
| 48 | about 16 points |
| 96 | about 11 points |

The held-out run uses 48 instances, 8 per family. Before it starts, the paired deviation is estimated from the development runs at the chosen levels, and its upper 80% limit gives the detectable difference stated in the protocol.

**5. Calibration plan and cost.**

| Step | Instances | Large-model episodes |
|---|---|---|
| Screening at one level per family | 24 | 24 |
| One retune, if needed | 24 | 24 |
| Held-out comparison | 48 | 48 |
| Team arrangements, 8 instances each, three ways | 8 | 24 |

- The level rule is fixed beforehand: screen at level 4; if the large model averages 85 or more, retune towards level 5; if below 30, towards level 3.
- At pilot prices this is roughly 160 to 230 dollars. The default limit is 200, and the team step goes first if it is exceeded.
- Eight team instances can only show very large effects. The report says so.

**6. The protocol is written first.** `bench/protocol.md` fixes the endpoint, sizes, exclusions and gates C and D, and is committed before any held-out episode.

**7. Causes of failure use ordered rules on events.** For example: lost in ascent, propellant margin, power, crew limits, missed encounter, misread instrument, ran out of calls, gave up. Unmatched episodes are listed, not forced into a class.

## Risks / Trade-offs

- [Only two model sizes from one family are available here] → State it in every report. The command adapter lets the user add others.
- [Agents peek at source or logs] → Run from a stripped copy and scan transcripts for forbidden paths; exclude and count offenders.
- [Tuning on development seeds overfits] → Gate D uses held-out seeds once, and the result stands.
