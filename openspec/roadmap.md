# Roadmap: from simulator to instrument

> All four stages were delivered in December 2026. This page is kept as the record of the plan and its evidence. For results and next steps see [docs/report-card.md](../docs/report-card.md).

## Aim

Farpoint simulates well but does not yet measure well. The next session makes results fair, spreads models apart, and reports differences with honest uncertainty. New physics is out of scope.

## Order

1. `stabilise-simulation-core`: results depend only on what is commanded and when
2. `add-generated-scenarios`: levels, tight budgets, open-ended scores, four families
3. `add-diagnosis-and-teams`: hidden faults and the `stricken` family, then divided teams and the `convoy` family
4. `add-benchmark-harness`: suites, statistics, calibration

Each can be archived alone and leaves the project usable. Harness work can start beside step 3, once step 2 has fixed the scenario identity.

## Evidence gathered while planning

**1. Checking in more often changes the outcome.** Reference logs at seed 1 were repeated with every `advance` limited to 37 s pieces (longer on long coasts, at most about 300 pieces), keeping its own stop conditions:

| | Current version | Throwaway fix |
|---|---|---|
| Classic: same number of objectives | 17 of 22 | 20 of 22 |
| Realistic: same number of objectives | 7 of 22 | 21 of 22 |
| Identical final state, both modes | 0 of 44 | 22 of 44 |

- Main cause in realistic mode, a regression from commit `7e22424`: each `advance` marks running engines as off, so the next one consumes an ignition. Sixty seconds of flight cost 1, 3, 6 or 12 starts for steps of 60, 20, 10 or 5 s.
- Second cause: steps are cut at the caller's end time, and each call closes with extra bookkeeping.
- The fix corrected ignition and kept the state from before a shortened step. The runs still differing mostly involve `until` conditions or cached trajectories, which the design now covers.

**2. Resources do not bind.** Budget divided by the cost of a plain scripted solution has a median of 3.4 (range 2.0 to 7.5, leaving out `lifeboat` and `campaign`). Deadlines reach 185 times the scripted time. Plain solutions meet the cost par in 11 of 22 missions.

**3. Strong models are at the ceiling; small ones are erratic.** Pilot in realistic mode on a copy with the ignition fault removed:

| Mission (assist) | Model | Scores by seed |
|---|---|---|
| crew-orbit (manual) | small | 18.3, 91.8, 18.3 |
| luma-lander (manual) | small | 95.8, 93.2, 93.5 |
| dead-bird (standard) | small | 0, 100, 96.9 |
| luma-crew, farside, pip-sample (manual) | large | 100, 99.7, 100 (one seed each) |

- The tier 2 mission was the hardest for the small model, so tier labels do not predict difficulty.
- The small model's scores have a standard deviation of about 42 points.
- The two models flew different missions. These numbers steer the plan and do not compare the models.

**4. Luck depends on names.** Failures are keyed by seed, launch and part name. In seed 41 the part named `core` died at the same second in three missions. Renaming a part changes its fate.

**5. Confirmed faults.** `attitude: node` in a program never turns the vessel. `check_design` throws on some malformed layouts. A dead probe core still obeys commands. The state hash ignores the star system. A throttle that dithers around zero burns ten ignitions in seconds. After a crew member dies, nothing says that "everyone home" is out of reach.

## Changed since the last discussion

- **API keys are not needed to calibrate.** Agents available here can play, and a command adapter lets any agent program play. So far this reaches two model sizes of one family, not several vendors.
- **Vessel identity.** The plan was to test it, not rebuild it. The random docking test then failed on chains of three or more vessels, so it was rebuilt after all.
- **Six families, not eight.** Contact networks and a market-driven agency are left for later.
- **No tempo mode.** A fixed cost per call would punish careful reading, not slow thinking, and would burden teams three times over.

## Gates

| Gate | Pass condition | If it fails |
|---|---|---|
| A. Fairness | Split and unsplit flights end in the same state and report each event once (task 3.4 of the first change) | Stop feature work until it passes |
| B. Feasible | The witness completes every offered instance under its final limits and directives | Reject the instance; drop a family that loses more than a quarter |
| C. Spread | On development seeds, in at least 4 of 6 families at the chosen level: the large model averages below 85, and leads the small one by at least 15 points | Retune once, then report the ceiling plainly |
| D. Discrimination | On held-out seeds the paired large-minus-small difference has a 95% interval above zero | Report as inconclusive with the detectable difference |

Gates C and D ask different questions. C can pass by chance with four instances per family, so only D supports a claim. Tuning uses development seeds only. Held-out seeds are used once.

## Model cost

In the pilot an episode showed a cost of about 0.02 to 0.07 dollars for the small model and 1.3 to 1.9 for the large one. The calibration plan has at most 120 large episodes, so roughly 160 to 230 dollars at the shown prices. Default limit: 200 dollars, with the team comparison dropped first.

## If the session runs short, cut in this order

1. Viewer additions beyond scenarios and directives
2. Shifted worlds
3. The team comparison run, then the `convoy` family
4. The `shield` family

Never cut: gate A, witness checks, held-out seeds.
