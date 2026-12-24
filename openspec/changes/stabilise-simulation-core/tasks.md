# Tasks

## 1. Urgent repair

- [x] 1.1 Stop `advance` from clearing running engines and commit this alone; verify one ignition is counted for 60 s of burn in steps of 60, 20, 10 and 5 s
- [x] 1.2 Fix node attitude in programs and stale pointing error; verify with a test that compares program and direct control
- [x] 1.3 Return a named error for doubly occupied joints; verify with the layout that crashed in the pilot

## 2. Layout of the source

- [x] 2.1 Format all TypeScript to one width in its own commit; verify type check and tests are unchanged
- [x] 2.2 Move tools into `src/server/tools/` by subject with no behaviour change; verify that tool names and schemas are identical before and after

## 3. Time stepping

- [x] 3.1 Add the anchor with projection-only observation; verify hash equality and once-only events on `resupply`, where the supply warning now moves with the call pattern
- [x] 3.2 Declare which tools change the flight and restore caches after refused calls; verify that messages, lists and refused commands leave the final hash unchanged
- [x] 3.3 Make samples and conditions observe only; verify equal stop times and hashes for split and unsplit `until` calls
- [x] 3.4 Add the split test over all reference logs in both modes: 37 s and 600 s pieces, capped at 300 per call, for whole flights, and 1 s and 7.3 s pieces plus seeded random cuts in windows around commands, burns, encounters and landings; run a fast subset in `npm test` and the rest as `npm run test:splits`; verify gate A
- [x] 3.5 Add the star system to the hash, raise the log version and refuse old logs; verify a changed moon mass changes the hash and an old log gets the message
- [x] 3.6 Measure 1000 one-second advances before and after; verify at most 0.5 ms per call

## 4. Hazards and notices

- [x] 4.1 Change failure keys; verify renaming parts changes no failure, reset or repair, and that two missions with one seed differ
- [x] 4.2 Make a dead core lose control, with reset as the exception; verify crewed, spare-core and running-program cases
- [x] 4.3 Warn about restarting throttles; verify the guide's own landing program gets the warning, then correct that example
- [x] 4.4 Add out-of-reach conditions for crew loss, passed deadlines and destroyed targets; verify each once, including crew-orbit after a death
- [x] 4.5 Add randomised dock and undock sequences that check ids, crew, history and stores; verify 200 seeded sequences (this exposed swapped identities in chains of three or more vessels, so parts now record the vessel they belong to)

## 5. Integration

- [x] 5.1 Run all references on seeds 1 to 3 in classic mode and update the README; verify seed 1 solves everything
