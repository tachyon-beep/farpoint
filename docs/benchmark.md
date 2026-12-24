# Running the benchmark

Compares models or agents on the generated scenarios, with a spending limit and honest error bars. [`bench/protocol.md`](../bench/protocol.md) fixes the rules of a comparison before it starts.

Latest results: [`bench/results.md`](../bench/results.md). In a held-out comparison of 48 scenarios, gpt-6.2-sol beat gpt-6-luna by 44.8 points (95% interval 33.5 to 56.1).

## Before the first paid run

1. Put a key into the environment. It is never written to disk or to logs:

   ```sh
   export FARPOINT_API_KEY=...
   ```

2. Check the two prepared participants, `gpt-6.2-sol` (strong) and `gpt-6-luna` (small), which need an OpenAI key. `--ping` sends one tiny paid request each:

   ```sh
   node src/cli.ts bench doctor --participant bench/participants/gpt-6.2-sol.json --participant bench/participants/gpt-6-luna.json --ping
   ```

3. See what it may cost, then try the two smallest missions, which cost a few cents. The limit counts all runs under `bench/runs` together:

   ```sh
   node src/cli.ts bench plan bench/suites/screen.json --participant bench/participants/gpt-6.2-sol.json --participant bench/participants/gpt-6-luna.json
   node src/cli.ts bench run bench/suites/smoke.json --participant bench/participants/gpt-6-luna.json --max-dollars 2
   node src/cli.ts bench report bench/runs/smoke
   ```

## Screening

```sh
node src/cli.ts bench run bench/suites/screen.json --participant bench/participants/gpt-6.2-sol.json --participant bench/participants/gpt-6-luna.json --max-dollars 200
node src/cli.ts bench report bench/runs/screen
```

- An interrupted run continues with the same command. `--max-dollars` covers all runs under `bench/runs` together, so repeat the same number each time.
- After screening, set levels by the rule in the protocol, commit it, then run `final.json` once. Its present seeds and those of `teams.json` were played in December 2026; put new ones in before making a further claim. `teams.json` compares one agent, a divided team and one agent switching roles.
- Other models: copy a file in `bench/participants`. `api` speaks to a model directly: provider `openai` is OpenAI's Responses API, `anthropic` the Claude API, `openai-chat` any server with the older Chat Completions format. The prepared Claude files take their key from `FARPOINT_ANTHROPIC_API_KEY`. `command` starts any agent program that can use MCP, `external` waits for an agent you connect by hand.
- Between screening and the final run you set levels and may repair what screening showed. Then freeze: `bench check bench/suites/final.json --level <family>=<level> --write`, fill in the protocol, commit both, and only then run `final.json`. From that moment on change nothing. A changed suite is refused; a changed simulator is flagged in the report.

