# Review of Farpoint, December 2026

Independent evaluation. Figures come from the scripts in `review/` (see `review/README.md`). "Verified" means I ran or computed it; "inference" means I read it in code and did not run it. Raw transcripts were read in `bench/runs` (not in git).

## Verdict

Farpoint is a real, working simulator with an honest harness, and it shows beyond doubt that a strong model outflies a weak one. It does not yet show what the owner asked for: that it tells strong models apart, tells teams apart, or measures planning and diagnosis. For a strong model the score is a band around 75 to 100 plus occasional zeros, and nine of the thirteen zeros the two strong models got were not their doing (five from a deadline bug, four from dice). **Strongest:** every flight replays to the same state and score, and the builder's statistics are careful and pre-registered. **Weakest:** the `stricken` family, sold as diagnosis under lying instruments, is solved by a fixed two-test recipe, and the cheap model does it about as well as the strong one.

## Findings

**1. Most of a strong model's score variance is zeros, and most zeros were not skill.** Verified.
- gpt-6.2-sol: 12 of 92 solo flights score zero; the zero/non-zero split carries 91% of its score variance; its non-zero scores have SD 10 (`review/power.py`).
- All 13 zeros of Sol and Astra, from events and final summaries (`review/zeros.py`): 5 are the deadline bug (the model docked or grappled, then the deadline jumped into the past), 4 are a random engine shutdown with money for exactly one launch, 4 are the model's own.
- The repository's own 60-point reference flight, flown again with hazards on, scores zero in 6 of 60 `tanker` and 2 of 30 `shield` instances (`node review/fate-noise.ts tanker 4`; the reference is proven with failures off, `src/server/session.ts:161`).
- Fates are keyed by seed, launch number and part type (`src/core/hazards.ts:38`), so two models on "the same" instance get different dice unless they pick the same engine. On seed 1001 Sol and Astra both chose a Zephyr upper stage and both lost it.
- Meaning: a comparison of two strong models is mostly a comparison of luck. Astra minus Sol has SD 18.9 over 24 pairs, but 10.2 over the 22 pairs where neither scored zero.

**2. `stricken` does not measure diagnosis.** Verified.
- I flew level 5, seed 5402 by hand: one `flow_check`, one repair, burn, stage, parachutes. Eleven calls, score 86.3; Sol got 83.5 and Luna 85.1 on that instance (`review/fly-stricken.sh`, log replays with `MATCH`).
- Three scripted policies on 40 fresh level 5 instances (`node review/stricken-policies.ts`): no diagnosis scores 0 everywhere; two engine tests plus one repair, ignoring every other fault, scores 77.7 on Tellus-orbit instances (reference: 60) and 41.2 on Luma ones.
- Why: the critical fault is always in the engine and is one of two causes (`src/scenarios/stricken.ts:26`); the score falls with time, so the thorough reference earns 60 where the two-test recipe earns 78.
- In the data: held-out Sol 82.2, Luna 68.5 (difference +13.7, interval -8.4 to 35.9); in the second screening Luna led 70.5 to 42.4.
- What holds up: doing nothing fails every time, and Luma instances do punish ignoring the tank leak.

**3. The headline holds, and is conservative.** Verified.
- Sol minus Luna +44.8 over 48 pairs; my plain paired computation gives SE 5.9. Without the six bug-hit instances +49.2 (builder's family-weighted figure: 51.1).
- `npm test`: 172 of 172 pass. `npm run audit -- teams`: 24 of 24 flights match logs and scores. I did not run the five-minute audit of `final`.
- Limits did not decide it: no conversation reached the 600,000-character point where old tool results are shortened, and the largest prompt was 223k tokens (`review/context.py`). Tool errors are 3.4% of calls for Luna, 1.3% for Sol. Two of 216 flights hit the reply cap.
- I extended the "checking in often changes nothing" gate to the benchmark itself, which the repository never did (its gate covers only the fixed missions, `src/eval/splits.ts:94`): 12 of 12 held-out flights end identically when every wait is cut into 37 s pieces (`review/split-check.ts`).

**4. Ceilings and uneven scales leave little room at the top.** Verified.
- `convoy`: seven of eight held-out Sol flights score 99.4 to 99.6. The reference lands one ship of six, so 60 points sit in the bottom 1 to 3% of the range (67 kg scores 60.1, the bound is 5,400).
- `shield`: Sol's held-out successes span 81 to 84 although it raised the asteroid 13 to 20 times as far as the reference; the log scale folds that into about 23 points.
- `stricken` cannot exceed about 90 (100 needs a return at time zero).
- Meaning: 60 is not one unit across families, and the family mean mixes a saturated family with compressed ones.

**5. Statistical power for the question that matters.** Verified from the CSV.
- Two strong models, paired, SD 18.9: 39 instances to find the observed 8.6 points with 80% power, 113 to find 5. At 3.11 dollars per pair (2.39 Astra + 0.72 Sol) that is 121 and 351 dollars.
- At the SD of the pairs without zeros (10.2): 12 and 33 instances.
- The builder's "not established" for Astra over Sol (-2.4 to 19.7) is its pre-registered interval; a plain paired t gives 2.24 on 23 degrees of freedom, just past 5%. Neither is a result.
- No instance was played twice by the same model, so run-to-run noise is unknown. Solo against role-switching comes nearest (SD 0.9), but only on the two ceiling families.

**6. Teams: nothing measured, and the setup could not have measured it.** Verified.
- Solo 91.0, switching 90.9, divided 87.9, on two families where solo Sol is already at its ceiling; the divided team cost 4.2 times as much (1.18 against 0.28 dollars).
- The division does not force teamwork: as pilot in a divided `stricken` session I could call `plan_maneuver` and order a repair with a guessed cause; only tests and telemetry were refused.
- What holds up: the transcripts show real coordination (a navigator finding a route two hours faster, an engineer pumping propellant out of a leaking tank instead of spending a kit). The score cannot see it.

**7. `tanker` at level 4 does not test what it says.** Verified.
- Seed 5002: deadline 4,050 s, budget 19,440 against a reference cost of 14,400. All 28 `tanker` flights made at most one launch. The brief says "any number of flights"; the stated purpose is "reuse and cost per kilogram".

**8. Realism claims against the code.** Mixed; body data verified through `get_body`, physics by reading (inference).
- "Invented star system, nothing to memorise" does not hold: Tellus has Kerbin's constants (mu 3.5316e12, radius 600 km, day 21,549 s, atmosphere 70 km, scale height 5,600 m; KSP's values from memory, not checked against a source). The `shifted` world never appears in a suite and never moves the home planet.
- The physics is what the guide says: patched conics, fixed steps under thrust and in air, Kepler rails otherwise; real 3D rigid-body attitude while ticking, instant pointing on rails; heating admittedly exaggerated (`src/core/physics.ts:25`); touchdown is a one-shot classifier. KSP-like, yes. "Realistic" means hazards, not fidelity.
- What I tripped over: the guide's ascent program, copied verbatim under a rocket I designed, fell back and burned up (`review/flight-tanker-l4-s5002.jsonl`, score 0). So launches need real engineering, which speaks for the benchmark. But the transfer and rendezvous planners and the printed landing and docking programs do much of the orbital work at `standard`, and no run varied the assist level, so their share of the score is unknown.

**9. Smaller things.** Verified.
- The simulator fingerprint leaves out `src/eval/pilot.ts`, which fixes every budget, deadline and 60-point mark (`src/bench/episode.ts:57`).
- `prospector` rewards volume: Sol averages 209 of 250 replies there in the held-out run, and its score correlates +0.5 with replies.
- Castaways who die cost nothing; one flight scored 87.8 with two dead.

## On the builder's own account

- **Too kind.** "It shows why, not only how much" rests on one `stricken` pair from screening. That is the family that separates the models least, and the lesson drawn ("measures the habit") is the two-test recipe of finding 2.
- **Wrong attribution.** README and `bench/results.md` blame `tanker` and `shield` noise on engine failures. In the held-out run five of Sol's six zeros there were the deadline bug; one was an engine.
- **Misleading heading.** "Results do not depend on accidents" describes replay determinism. Outcomes depend heavily on accidents, as the same page admits further down.
- **Known and left in.** The roadmap recorded before the paid run that "luck depends on names"; the dice still went into the held-out comparison.
- **Too harsh.** The protocol slip (committed 52 minutes late) is immaterial given the fingerprint.
- **Silent on:** findings 2, 5 (no repeat runs), 6 (porous roles), 7, the Kerbin constants, the unused shifted world, the reference being proven without failures, and the fairness gate never having been run on the benchmark families.
- **Next steps.** Its item 1 (repeat Sol against Luna, 40 dollars) buys almost nothing: the gap is more than seven standard errors wide. Its item 2 (average over several fates) multiplies cost and is no better than more seeds; remove the fatal dice instead. Items 3 and 5 are right.

## Free work first

Each has an offline check; none needs a key.

1. **Remove non-skill zeros.** No single part failure may end a one-launch mission: drop `shutdown` and dead-core fates on first launches, or fund one relaunch after a failure. Check: `node review/fate-noise.ts tanker 4` and `shield 4` report no flight below 30 (today 6 of 60 and 2 of 30). Put the classification of `review/zeros.py` into the report (by the builder's count 27 of 48 Sol flights have no cause assigned).
2. **Make `stricken` need diagnosis.** Draw the critical subsystem at random; pair it with a look-alike instrument fault (`chamber_sensor` beside `feed_leak`); stop paying for speed alone. Check: in `node review/stricken-policies.ts 5` the `engine` policy scores below 40 on both orbits and `none` stays 0.
3. **Fix scales and ceilings.** Make each reference a competent flight (six ships in `convoy`, not one), harden `convoy`, and have `bench check` print reference/bound per family. Check: a scripted best effort stays below 90 in every family.
4. **`tanker`:** give time and money for two flights, or rewrite the brief and purpose.
5. **Roles:** in divided sessions refuse planning tools to the pilot, and guessed repairs to anyone but the engineer.
6. **Gates and bookkeeping:** put `review/split-check.ts` into `npm test`; add `src/eval/pilot.ts` to the fingerprint; use `world: shifted` in held-out suites or drop the "nothing to memorise" claim.
7. **Pre-register two endpoints** for strong-model comparisons: rate of scores under 5, and score given no such flight.

## Lines of effort for the next 200 dollars

Costs per mission from `bench/data/2026-12.csv`: Luna 0.08, Sol 0.75 (held-out mix), Astra 2.39, divided Sol team 4.2 times solo. If a newer model is used, measure its cost on four missions first and rescale. New seeds throughout (not 1xxx, 5xxx, 9xxx).

**1. Does the repaired instrument behave? About 15 dollars.**
- Work: new `bench/suites/screen2.json`, six families, three development seeds each; `node src/cli.ts bench run` with Sol and Luna. 18 x (0.75 + 0.08) = 14.9.
- Settles: no family where Sol averages 95 or more; no zero caused by dice or a directive; Sol ahead of Luna in `stricken`.
- Stop: one repair-and-rerun of a failing family (inside the reserve); a family that fails twice is dropped from line 2.
- First: free items 1 to 4. Risk: three instances per family can pass by chance.

**2. Can it tell two strong models apart, and how repeatable is one model? About 93 dollars.**
- Work: `final2.json`, six families x four held-out seeds, protocol committed first. `bench run` it with Sol and Astra (or the strongest affordable model), then once more with Sol alone into a second `--out` directory under `bench/runs`, so one spending limit covers both. 24 x (2 x 0.75 + 2.39) = 93.4.
- Power: 24 pairs detect 10.8 points at the old SD of 18.9, and 5.8 if the SD falls to about 10. The 24 Sol-Sol pairs give run-to-run SD to within about -15% and +24%.
- Settles: interval excluding zero, separation shown; interval inside plus or minus 7, "equal within 7"; otherwise report the detectable difference. If run-to-run SD exceeds half the between-model SD, later rounds should buy repeats, not seeds.
- Stop: play two instances per family first (47 dollars); halt if any zero is again not the model's doing, or if Astra exceeds 3.50 per mission.
- First: line 1 passed. Risk: a true gap under 6 points stays unresolved.

**3. Planning, or the planners? About 28 dollars.**
- Work: copies of `final2.json` with `assist` changed, and a copy of `gpt-6-luna.json` with effort `high`. Luna at `manual`, `standard`, `full`, and at high effort on all 24 instances: 96 x 0.08 = 7.7, allow 10. Sol at `manual` and at `full` on two instances per family: 24 x 0.75 = 18.
- Settles: if Luna at `full` reaches Sol at `standard`, the score measures the flying that autopilots replace; if Sol at `manual` equals Sol at `standard`, the planners do not carry it. If high effort lifts Luna by 20 or more, the table ranks settings, not models.
- Stop: Sol at `manual` above 1.50 per mission, cut to one instance per family. Risk: twelve Sol pairs detect only about 15 points.

**4. Is this one vendor's ranking? About 21 dollars.**
- Work: the prepared `claude-haiku-5-5.json` (24 instances, priced like Luna: 2.4) and `claude-opus-5-6.json` (12 instances; twice Sol's token prices, so an estimated 1.50 each: 18). Cost unmeasured: `bench doctor --ping`, then four missions, before the rest. Without an Anthropic key, another vendor through `openai-chat`.
- Settles: descriptive rows, no claim. A harness that breaks on a second vendor shows up here.
- Stop: Opus above 2.50 per mission, stop at six.

**5. Does a team help where there is room? About 10 dollars.**
- Work: Luna on the 24 instances as a divided team of three (24 x 0.08 x 4.2 = 8.1) and switching roles (24 x 0.08 = 1.9); solo comes from line 3. Sol is left out: it has no headroom, and a divided Sol team on this mix would cost about 3.15 a mission.
- Settles: Luna has 75 points of headroom, so a team effect of 20 or more would show, and switching separates "a second look" from "divided knowledge". Only if Luna's team gains: six Sol team missions from the reserve (6 x 3.15 = 19).
- First: free item 5. Stop: none needed at this size. Risk: Luna's noise (SD above 30) hides anything smaller.

Total 15 + 93 + 28 + 21 + 10 = 167 dollars. Reserve 33: 19 for the conditional Sol team, the rest for one rerun in line 1 and for overruns.

## What not to do

- Do not rerun Sol against Luna as the main event; the answer is known.
- Do not average over fates or add repeats to cure noise before the fatal dice are gone; that pays several times over for what a rule change gives free.
- Do not buy more divided-team runs of Sol on `convoy` and `stricken`: ceiling, at four times the price.
- Do not add physics (n-body, bending) or new families; fidelity is not what limits the measurement.
- Do not reuse played seeds, change levels after seeing line 2, or correct scores by hand.
- Do not run the 240-day campaign: no reference, unbounded cost.

## If only one thing is done

Free item 1, then line 2. Take out the zeros that are not skill, prove it with `review/fate-noise.ts`, and then test once, with a repeat, whether two strong models can be told apart. That is the claim the project exists for, and it is the one still open.
