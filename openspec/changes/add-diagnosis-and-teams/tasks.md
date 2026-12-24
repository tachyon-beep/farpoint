# Tasks

## 1. Diagnosis

- [ ] 1.1 Add the instrument layer with healthy instruments and route every reading through it; verify that all existing tests and reference hashes are unchanged
- [ ] 1.2 Build the fault catalogue and the `expert` setting; verify each fault changes the readings it should, and nothing in `realistic` changes
- [ ] 1.3 Add instrument faults and `get_telemetry` with history; verify with the differential test that no channel returns the true value
- [ ] 1.4 Add `run_test` and repairs with a suspected fault, both refused in rehearsals; verify right and wrong repairs, with time and spares
- [ ] 1.5 Add the scripted diagnostician; verify it identifies every fault and random repair does much worse
- [ ] 1.6 Scan all tools, images and public views for fault names; verify none appears
- [ ] 1.7 Write the diagnosis guide with symptoms and tests but no answer key; verify it names every channel and test

## 2. Stricken ship

- [ ] 2.1 Build `stricken` with injected faults and its witness; verify gate B on 10 seeds at each level
- [ ] 2.2 Fly one blind expert case; verify the report shows diagnosis was needed and possible, and fix unfair behaviour

## 3. Teams

- [ ] 3.1 Add tokens for divided sessions and a referee token for the viewer; verify requests without a token are refused on every address
- [ ] 3.2 Add ownership at the point of reading and for programs; verify every role against every tool with the scan
- [ ] 3.3 Add role briefings and the ready protocol; verify refusal, override, reset after advancing, and a silent member
- [ ] 3.4 Add the role-switching soloist; verify equal starting hashes in the three arrangements
- [ ] 3.5 Build `convoy` and its witness; verify gate B on 10 seeds at each level
- [ ] 3.6 Fly one blind three-member team; verify members had to exchange readings to succeed, and document team play in the README
