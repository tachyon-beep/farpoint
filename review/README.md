# Scripts behind REVIEW.md

Run from the repository root. Nothing here calls a model or writes outside this clone.

| File | What it gives | Needs |
| --- | --- | --- |
| `scores.py` | Means, SDs and cost per run, participant, family | `bench/data/2026-12.csv` |
| `power.py` | Paired differences, zero share of variance, sample sizes, score against effort, cost per mission (`cd review && python3 power.py`) | the CSV |
| `stricken-policies.ts` | Three scripted policies on `stricken`: no diagnosis, engine only, the repository's reference (`node review/stricken-policies.ts 5 7001 40`); output in `stricken-policies.out` | nothing |
| `fate-noise.ts` | The 60-point reference flown again with hazards on (`node review/fate-noise.ts tanker 4 7001 60`); outputs in `fate-noise-*.out` | nothing |
| `split-check.ts` | Benchmark flights flown whole and with every wait cut into pieces; output in `split-check.out` | `bench/data/2026-12-logs.jsonl.gz` |
| `fly-stricken.sh`, `fly-stricken.out`, `flight-stricken-l5-s5402.jsonl` | The reviewer's own eleven-call flight, score 86.3 (`node src/cli.ts replay review/flight-stricken-l5-s5402.jsonl`) | a server on port 8990, see the script |
| `flight-tanker-l4-s5002.jsonl` | The reviewer's failed `tanker` flight with the guide's ascent program, score 0 | nothing |
| `logs.py` | Lists or prints the published call logs | the logs file |
| `zeros.py`, `causes.py`, `transcript.py`, `context.py` | Why strong models scored zero; recorded causes; one transcript in full; whether old tool results were shortened | the raw runs in `bench/runs` (read-only, not in git) |
| `npm-test.log` | `npm test`, 172 of 172 passing | nothing |
