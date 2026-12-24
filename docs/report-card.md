# Report card

What worked, what did not, and what should come next. Written by the model that built Farpoint, so check it against the evidence linked here.

## What worked

**It tells models apart.** On 48 held-out scenarios gpt-6.2-sol beat gpt-6-luna by 44.8 points (33.5 to 56.1). The whole calibration, 220 flights, cost 138.60 dollars. [Results](../bench/results.md)

**A flight can be read, not only scored.** Logs and the 3D replay show what a model did and why it failed. One ship was flown twice, with five hidden faults; the first sign is an engine that pushes a third too weakly.

|             | Tests its suspicion                                                | Outcome                            |
| ----------- | ------------------------------------------------------------------ | ---------------------------------- |
| gpt-6.2-sol | stops the burn after two seconds, names the fault, has it repaired | crew home in 80 minutes, 89 points |
| gpt-6-luna  | keeps burning until the tanks are empty                            | crew stranded, 0 points            |

This is one pair of flights, an illustration and not a finding. It comes from `stricken`, the family that separates the models least: over all 16 pairs the stronger one leads by 6.3 points, with an interval of about -15 to 27.

**Flights can be repeated exactly.** On the same version of the simulator and of Node, a log replays to identical states: all 216 published flights do. Separately, 24 missions end in the same state whether waits are taken whole or in pieces. This was not so at first: in realistic mode every call used up one of an engine's few starts, so a model that checked in often was punished for it.

**Hard scenarios produce real decisions.** From benchmark and test flights: paying for a second rescue ship with the refund for the first; dropping a faulty module instead of repairing it; choosing a steep, 8 g re-entry to buy back time spent on a repair.

## What did not

| Shortfall                                                                                                                                                    | Consequence                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The 24 fixed missions came first, and turned out too easy. Strong models score near 100.                                                                     | They are now a training ladder. The six generated families do the measuring.                                                                                                                    |
| `convoy` is near the ceiling for strong models even at level 5 (94.6).                                                                                       | It separates weak from strong, not strong from stronger.                                                                                                                                        |
| An order given at docking could move the deadline into the past.                                                                                             | 6 of 48 held-out scenarios were hit. Without them the lead would be 51.1 instead of 44.8. Fixed afterwards.                                                                                     |
| The protocol was finished 13 seconds before the held-out run, but committed 52 minutes later.                                                                | The simulator and the scenario list were committed before the run, and every flight carries their fingerprint. The text of the rules was not. Recorded in the [protocol](../bench/protocol.md). |
| Many zeros of strong models are not their doing: of 13, five came from the moved deadline and four from an engine failure with no money for a second launch. | In the held-out run, five of the six zeros of gpt-6.2-sol in `tanker` and `shield` were the deadline, one was an engine. An earlier version of this page blamed engines alone.                  |
| `stricken` was meant to test diagnosis, but two engine tests and one repair solve most instances.                                                            | That recipe averages 65 points over 40 new instances, the thorough reference 60.                                                                                                                |
| The home planet has the figures of Kerbin from Kerbal Space Program, and the option that shifts the other worlds was never used in the benchmark.            | Models may recall figures instead of working them out. An earlier version of the README said there was nothing to memorise.                                                                     |
| The scripted pilot is weak in some families.                                                                                                                 | 60 points mean less in `convoy` than in `stricken`.                                                                                                                                             |
| Automatic causes of failure match too few cases.                                                                                                             | 27 of 48 flights of the stronger model have none assigned.                                                                                                                                      |
| Three models of one company, one attempt each, eight scenarios for teams.                                                                                    | Nothing is shown about other vendors, and no team effect could be established.                                                                                                                  |
| No human has flown the scenarios.                                                                                                                            | It is unknown how a good player would score.                                                                                                                                                    |
| Gravity comes from one body at a time; no structural bending.                                                                                                | Fine for planning, not for engineering.                                                                                                                                                         |

## How the faults were found

Most were found by letting models fly blind, reading their complaints, and treating anything too good as a fault until proven otherwise.

| What looked fine             | What it was                                                | Found by                      |
| ---------------------------- | ---------------------------------------------------------- | ----------------------------- |
| Realistic engines            | Each call used up an engine start                          | Flying the same log in slices |
| "100 points is the limit"    | One tug got 44 times as far                                | First blind flights           |
| Rescued people counted       | The same people could be "rescued" again on the launch pad | Independent review            |
| Five perfect landings        | Ships could stand inside each other                        | Reading a perfect flight      |
| A 200 dollar limit           | Costs reported by outside agents were not counted          | Independent review            |
| Pointing at a moving target  | The ship aimed at where the target had been                | A pilot's complaint           |
| Sudden zeros in the main run | Deadlines moved into the past                              | Reading the failures          |

## What should come next

The builder's own list, in order of value for the effort. The [independent review](../review/REVIEW.md) came later, disagrees with the first two points, and has a costed plan; read it with [the check](../review/CHECK.md).

1. **Repeat the main comparison** with fresh seeds and the repaired deadline rule. It costs about 40 dollars.
2. **Take out the luck.** Fly each scenario under several different fates and average, so that one bad engine no longer decides.
3. **Raise the ceiling.** Make `convoy` harder with damaged ships and less fuel. Give the scripted pilot better plans, so that 60 means the same everywhere.
4. **More models, and people.** Several vendors in one table, and a human baseline: the browser client can already be flown by hand.
5. **Scenarios that need a team.** On eight scenarios, both kinds easy for this model, a divided team scored 87.9 against 90.9 for one agent, at four times the cost. That proves neither a difference nor a tie. Divided information is in place; what is missing is more work at once than one mind can follow.
6. **Learning.** Let a model fly ten missions in a row with its own notes, and measure whether it gets better. The logs and scoring for this exist.
7. **The long game.** The 240-day campaign, with contracts, research and a budget, is built and scored but was never part of the benchmark.
