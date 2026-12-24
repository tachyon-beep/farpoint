# Protocol of the held-out comparison

Fill in every blank (`____`) after screening and commit this file before the first held-out episode. Nothing below may change afterwards.

## Question

Does the larger model score higher than the smaller one on the six families of Farpoint, at the levels chosen below?

- Participant A (expected to be better): ____ (file `bench/participants/____.json`)
- Participant B: ____ (file `bench/participants/____.json`)
- Simulator version (commit): ____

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

- Deviation of the paired differences in screening: ____ points. Its upper 80% limit: ____ points.
- Difference the held-out run can detect with 80% probability at that limit: ____ points. (At a deviation of 40 it is about 16.6.)

Both numbers are printed by `farpoint bench report` for the screening run.

## Rule for levels

Screening is played at level 4. For each family, look at the mean of participant A:

- 85 or more: use level 5.
- below 30: use level 3.
- otherwise: stay at level 4.

A family that moves is screened once more on new development seeds. There is one retune only; what it shows is reported and not acted on.

| Family     | Mean A at level 4 | Mean B at level 4 | Level chosen | Mean A after retune | Mean B after retune |
| ---------- | ----------------- | ----------------- | ------------ | ------------------- | ------------------- |
| tanker     | ____              | ____              | ____         | ____                | ____                |
| castaways  | ____              | ____              | ____         | ____                | ____                |
| prospector | ____              | ____              | ____         | ____                | ____                |
| shield     | ____              | ____              | ____         | ____                | ____                |
| stricken   | ____              | ____              | ____         | ____                | ____                |
| convoy     | ____              | ____              | ____         | ____                | ____                |

After levels are set, `farpoint bench check bench/suites/final.json --level <family>=<level> --write` replaces seeds for which the scenario is not offered. It shows nothing else about a held-out instance.

## Gates

- **C, spread (screening):** in at least 4 of 6 families at the chosen level, A averages below 85 and leads B by at least 15 points. Result: ____. If it still fails after the retune, the ceiling is reported plainly.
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

Those in the suite file, the same for every participant and for a whole team together. Spending of the run: ____ dollars at most. If it does not suffice, the team comparison is dropped first.

## What the result will not show

- It speaks about these two participants, these six families, these levels and settings.
- The reference solution flies with full assistance, so a score of 60 does not mean equal effort.
- Eight instances per team arrangement can show only very large effects.
