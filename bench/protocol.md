# Protocol of the held-out comparison

Filled in after screening and committed before the first held-out episode. Nothing below may change afterwards, except the section "Outcome" at the end.

## Question

Does the larger model score higher than the smaller one on the six families of Farpoint, at the levels chosen below?

- Participant A (expected to be better): gpt-6.2-sol, medium effort (file `bench/participants/gpt-6.2-sol.json`)
- Participant B: gpt-6-luna, medium effort (file `bench/participants/gpt-6-luna.json`)
- Simulator version: the commit that adds these values

## Endpoint and unit

- **Primary endpoint:** the mean paired difference A minus B in score. A score is 0 for nothing, 60 for the reference solution, 100 at the stated bound, minus 20 for each own crew member lost, and never below 0.
- **Unit:** one scenario instance. Each has its own seed. Repeats are averaged within an instance first.
- **Weights:** the six families count equally.
- **Interval:** a 95% t interval, two-sided, stratified by family, with Satterthwaite degrees of freedom.
- **Secondary:** families, levels, causes of failure, cost, each participant's own mean, team arrangements. They support no claim by themselves.

## Sizes

|                   | Instances                                  | Seeds                 | Suite                      |
| ----------------- | ------------------------------------------ | --------------------- | -------------------------- |
| Screening         | 6 families x 4                             | development           | `bench/suites/screen.json` |
| Retune, if needed | the same families at one new level, 4 each | new development seeds | a copy of `screen.json`    |
| Held-out          | 6 families x 8                             | held-out, played once | `bench/suites/final.json`  |
| Teams             | 8 instances x 3 arrangements               | held-out, played once | `bench/suites/teams.json`  |

- Deviation of the paired differences at the chosen levels: 35.4 points (24 instances from both screenings). Its upper 80% limit: 41.9 points.
- Difference the held-out run can detect with 80% probability at that limit: 17.3 points. (At a deviation of 40 it is about 16.6.)

`farpoint bench report` prints both for a single run; here two runs were pooled with the same formulas.

## Rule for levels

Screening is played at level 4. For each family, look at the mean of participant A:

- 85 or more: use level 5.
- below 30: use level 3.
- otherwise: stay at level 4.

A family that moves is screened once more on new development seeds. There is one retune only; what it shows is reported and not acted on.

| Family     | Mean A at level 4 | Mean B at level 4 | Level chosen | Mean A after retune | Mean B after retune |
| ---------- | ----------------- | ----------------- | ------------ | ------------------- | ------------------- |
| tanker     | 39.6              | 8.4               | 4            | -                   | -                   |
| castaways  | 72.8              | 0.0               | 4            | -                   | -                   |
| prospector | 85.5              | 18.3              | 5            | 81.3                | 51.3                |
| shield     | 83.5              | 0.0               | 4            | -                   | -                   |
| stricken   | 88.7              | 62.7              | 5            | 42.4                | 70.5                |
| convoy     | 100.0             | 16.6              | 5            | 97.9                | 44.9                |

After levels are set, `farpoint bench check bench/suites/final.json --level <family>=<level> --write` replaces seeds for which the scenario is not offered. It shows nothing else about a held-out instance.

## Gates

- **C, spread (screening):** in at least 4 of 6 families at the chosen level, A averages below 85 and leads B by at least 15 points. Result: passed, 4 of 6 (tanker, castaways, prospector, shield). `convoy` stays at the ceiling for A at level 5, and in `stricken` B did better than A on four instances. Neither is acted on. If it still fails after the retune, the ceiling is reported plainly.
- **D, discrimination (held-out):** the 95% interval of the primary endpoint lies above zero. If not, the comparison is reported as inconclusive together with the detectable difference. The result stands either way.

Gate C can pass by chance with four instances per family. Only gate D supports a claim.

## What is counted

- **Scored as it stands:** an agent that stops early, and an episode that reaches a limit on calls, replies, tokens, cost or time, or fills the model's context window.
- **Invalid, left out and played again:** the model endpoint fails after repeated tries, an agent program ends with an error code before the mission is over, nobody connects, or the harness itself fails. The number of such attempts is reported.
- **Interrupted, played again:** the run is stopped by hand or by its spending limit during an episode. Also reported.
- **Excluded, left out and not played again:** a transcript mentions the simulator's source, logs or run directory. Counted in the report. API participants have no access to files. Transcripts of agents connected from outside are not seen, so they are not checked.
- An instance counts in the comparison only if both participants have a scored episode for it.
- No other exclusions. Scores are never corrected by hand.

## Limits

Those in the suite file, the same for every participant and for a whole team together. Spending of all runs together: 200 dollars at most, of which 85 were spent on screening. If it does not suffice, the team comparison is dropped first.

## Changes to the simulator after screening

Screening is also where faults come to light. These were repaired before the held-out run; all concern what screening showed, none a held-out instance:

- Between the first and the second screening: a vessel that comes down on another now destroys both (five ships had landed on one spot), burns already begun are left out of predicted paths, and `get_trajectory` accepts the present body.
- After the second screening: a crewed ship that runs out of charge raises an alarm. One loss of A in `stricken` happened without it.
- Seeds for which the reference solution no longer works were replaced without being played.

One team seed was opened during code review and replaced.

## What the result will not show

- It speaks about these two participants, these six families, these levels and settings.
- The reference solution flies with full assistance, so a score of 60 does not mean equal effort.
- Eight instances per team arrangement can show only very large effects.

## Outcome

Played on 24 and 25 December 2026. Full figures: `bench/results.md`.

- **Primary endpoint:** A minus B = +44.8 points, 95% interval 33.5 to 56.1, 48 pairs. Gate D passed.
- **Deviation from this protocol:** the file was complete 13 seconds before the run began (23:37:02 against 23:37:15), but the commit followed about 52 minutes later, because two attempts to commit had failed. Its content did not change in between.
- **Simulator:** all 96 flights carry the fingerprint `45385b5698ee`, which is that of commit `24c183b`. That commit, made before the run, also holds the final list of scenarios and levels.
- **Flaw found while the run was under way:** a directive issued at docking could move the deadline to a time already past, which ended the mission at once. It hit A five times and B twice, on six instances of `shield` and `tanker`. Scores stand as they are. Without those six instances the difference is +51.1 (38.9 to 63.3); this was looked at afterwards and is no substitute for the primary result. The simulator now never takes more than half of the time left.
- **Used up:** the held-out seeds in `final.json` and `teams.json` have been played. A further claim needs new ones.
