# Tasks

## 1. Engine

- [ ] 1.1 Add the scenario type, identity, level factors and `start_mission`/CLI support; verify equal values give equal hashes
- [ ] 1.2 Rewrite the witness helpers to use tool replies only; verify by running them through the MCP interface with no access to the session
- [ ] 1.3 Add limits from peak spending, the second witness run and caching; verify that the witness passes at every level and a sabotaged one is refused
- [ ] 1.4 Add open-ended scoring with crew losses; verify scores at zero, half, witness, bound and after a death
- [ ] 1.5 Add directives; verify that status, forecasts, rehearsals and the HTTP views reveal nothing before the trigger

## 2. Families

- [ ] 2.1 Build `tanker` with its design search bound; verify gate B on 10 seeds at each level
- [ ] 2.2 Build `castaways`; verify gate B likewise and that triage order changes the result
- [ ] 2.3 Build `prospector`; verify gate B likewise and that the best destination varies between seeds
- [ ] 2.4 Build `shield`; verify gate B likewise

## 3. Worlds and ladder

- [ ] 3.1 Add shifted worlds and computed guide figures; verify agreement with the planner on five seeds
- [ ] 3.2 Correct tier labels, list budget slack for the existing missions, and document scenarios in the README and guide; verify each documented command runs

## 4. Integration

- [ ] 4.1 Fly four blind missions, one per family at level 3; verify no unfair stop, leak or misleading text, and fix what they show
