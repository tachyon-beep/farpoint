# Tasks

## 1. Harness

- [ ] 1.1 Add suite files and an episode launcher with isolated directories; verify equal starting hashes for two participants and rejection of repeated seeds
- [ ] 1.2 Add API, command and external participants with shared limits; verify each with a scripted stand-in, including an agent that quits
- [ ] 1.3 Add resuming, invalid episodes and spending limits; verify by stopping a run halfway and by a failing endpoint

## 2. Analysis

- [ ] 2.1 Add the stratified paired interval and detectable difference; verify on simulated two-peaked scores at the real sample size that coverage lies between 93% and 97%
- [ ] 2.2 Add failure causes from logs; verify on the logs of scripted failures, one for each rule
- [ ] 2.3 Add the text and single-file HTML report; verify exploratory and inconclusive labels appear when they should

## 3. Viewer

- [ ] 3.1 Add scenario, directive, telemetry and readiness displays with referee mode; verify by screenshots and by checking that default data holds no hidden fault

## 4. Calibration

- [ ] 4.1 Screen six families at level 4 with both available models, 4 development instances each; verify gate C and record the results
- [ ] 4.2 Retune once by the fixed rule where gate C fails; verify gate B still holds and screen again
- [ ] 4.3 Commit the protocol with levels, sizes and detectable difference, then run 48 held-out instances once; verify gate D and publish the result whatever it is
- [ ] 4.4 If the limit allows, compare the three team arrangements on 4 `convoy` and 4 `stricken` instances; verify the report states what the sample can show

## 5. Close

- [ ] 5.1 Independent review of scoring, leaks and statistics; verify confirmed findings are fixed with regression tests
- [ ] 5.2 Update the README with how to run a suite, results and limits; verify from a clean clone
