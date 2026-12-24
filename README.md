# Farpoint

A deterministic space-flight simulator for finding out whether a language model, or a team of them, can plan and fly space missions. Comparable in depth to Kerbal Space Program: build a rocket from parts, launch it, plan transfers, rendezvous, dock, land, do science, and bring the crew home. Every action goes through an MCP server.

Simulated time moves only when a client asks for it, so model latency never affects the outcome.

## Run it

Needs Node 24 or newer.

```sh
npm install
npm test                 # physics, tools, MCP, replay, all reference missions
npm run reference        # scripted solutions, one line per mission
npm run test:splits      # slow: results must not depend on how often a caller checks in
npm run serve            # viewer at http://localhost:8420, MCP at /mcp
```

### Connect one model (stdio)

```json
{
  "mcpServers": {
    "farpoint": {
      "command": "node",
      "args": ["/path/to/this/repo/src/cli.ts", "mcp", "--mission", "luma-lander", "--assist", "standard", "--lock", "--view", "8420"]
    }
  }
}
```

`--view` also serves the browser viewer so you can watch. `--lock` stops the model from switching missions.

### Connect a team (HTTP)

```sh
node src/cli.ts serve --mission farside --assist standard --lock
```

Each member connects to `http://localhost:8420/mcp?name=<name>&role=<role>`. All share one mission and one clock.

| Role | May do |
|---|---|
| director | everything (in a divided team: contracts, override, end of mission) |
| pilot | fly, advance time, plan, science |
| navigator | plan burns, set targets |
| engineer | design, launch, operate parts, recover |
| scientist | experiments and crew |
| observer | read only |

### Divide the information

In an ordinary team everyone sees everything. In a divided team each member sees only its own instruments and must ask the others for the rest.

```sh
node src/cli.ts serve --mission convoy --level 3 --divided pilot,navigator,engineer --lock
```

- The server prints one address with a secret token for each member, and one for the viewer. Requests without a token are refused.
- Areas nobody was named for go to a stand-in: without a scientist, for example, the engineer looks after crew and science.
- Time moves only after every active member has called `ready`. Whoever holds command can override, which all can see. A member who stays silent for 40 calls no longer blocks.
- Programs may watch any quantity, since the vessel's computer reads it and nobody is told.
- `serve --referee` gives an ordinary session a referee address too. In expert realism it shows the true faults beside what the crew's instruments say.
- `--switching` lets a single agent take the roles in turn with `act_as`. Comparing it with a divided team separates the effect of divided information from that of several heads.

### Let the runner drive a model

```sh
ANTHROPIC_API_KEY=... node src/cli.ts play --mission orbit --assist manual --model <model-id>
OPENAI_API_KEY=...    node src/cli.ts play --mission farside --provider openai --model <model-id> --team director,navigator
```

`--base-url` points at another endpoint; use `--provider openai-chat` for servers that only know the older Chat Completions format. `--repeat 5` runs seeds 1 to 5. Results and full transcripts go to `runs/`.

## Benchmark

Compares models or agents on the generated scenarios, with a spending limit and honest error bars. `bench/protocol.md` fixes the rules of a comparison before it starts.

Latest results: `bench/results.md`. In a held-out comparison of 48 scenarios, gpt-6.2-sol beat gpt-6-luna by 44.8 points (95% interval 33.5 to 56.1).

### Before the first paid run

1. Put a key into the environment. It is never written to disk or to logs:

   ```sh
   export FARPOINT_API_KEY=...
   ```

2. The key is an OpenAI key. Check the two prepared participants, `gpt-6.2-sol` (strong) and `gpt-6-luna` (small). `--ping` sends one tiny paid request each:

   ```sh
   node src/cli.ts bench doctor --participant bench/participants/gpt-6.2-sol.json --participant bench/participants/gpt-6-luna.json --ping
   ```

3. See what it may cost, then try the two smallest missions:

   ```sh
   node src/cli.ts bench plan bench/suites/screen.json --participant bench/participants/gpt-6.2-sol.json --participant bench/participants/gpt-6-luna.json
   node src/cli.ts bench run bench/suites/smoke.json --participant bench/participants/gpt-6-luna.json --max-dollars 200
   node src/cli.ts bench report bench/runs/smoke
   ```

### Screening

```sh
node src/cli.ts bench run bench/suites/screen.json --participant bench/participants/gpt-6.2-sol.json --participant bench/participants/gpt-6-luna.json --max-dollars 200
node src/cli.ts bench report bench/runs/screen
```

- An interrupted run continues with the same command. `--max-dollars` covers all runs under `bench/runs` together, so repeat the same number each time.
- After screening, set levels by the rule in the protocol, commit it, then run `final.json` once. Its present seeds and those of `teams.json` were played in December 2026; put new ones in before making a further claim. `teams.json` compares one agent, a divided team and one agent switching roles.
- Other models: copy a file in `bench/participants`. `api` speaks to a model directly: provider `openai` is OpenAI's Responses API, `anthropic` the Claude API, `openai-chat` any server with the older Chat Completions format. The prepared Claude files take their key from `FARPOINT_ANTHROPIC_API_KEY`. `command` starts any agent program that can use MCP, `external` waits for an agent you connect by hand.
- Do not change the simulator, the scenarios or the suites between screening and the final run. A changed suite is refused; a changed simulator is flagged in the report.

## Generated scenarios

For testing, use these rather than the fixed missions: they cannot be memorised, limits are tight, and better results always score higher.

```sh
node src/cli.ts serve --mission tanker --level 4 --seed 7 --realism realistic --lock
```

| Family | Scored on | What it tests |
|---|---|---|
| tanker | propellant delivered to a depot for a fixed sum | vehicle optimisation, reuse |
| castaways | people brought home, weighted by health | triage, scheduling |
| prospector | science weighted by destination, under a mass limit | choosing where to go |
| shield | how far an asteroid of unknown mass is moved aside | acting under uncertainty |
| stricken | crew, ship and margin saved after a failure in mid-flight | diagnosis, improvisation |
| convoy | cargo landed by ships that arrive minutes apart | parallel work, precise landings |

- **Levels 1 to 5** set funds and time to 2, 1.6, 1.35, 1.2 and 1.1 times what a plain scripted solution needs on that very instance. Every instance is proven by flying that solution first, so starting one takes a few seconds. Instances that cannot be proven are refused, with another seed suggested.
- **Score:** 0 for nothing, 60 for the scripted result, 100 at a stated bound. Where the bound is a natural maximum the scale is linear; where there is none, every further doubling earns the same. Losing a crew member you launched costs 20.
- **Directives:** from level 2 on, requirements may change in flight: less money, less time, new targets, another distress call.
- **`--world shifted`** changes the mass and orbit of every body except the home planet, so figures must be worked out, not recalled.

The proof leaves out random failures and flares. In realistic mode an instance can therefore turn out harder than its level suggests; compare models on the same instances and average over seeds.

## Fixed missions

A training ladder. "Slack" is the budget divided by the cost of the scripted solution: these missions are generous, and strong models score close to 100.

| Id | Tier | Goal | Slack |
|---|---|---|---|
| hop, space | 1 | Suborbital crewed flights | 5.2, 2.0 |
| orbit | 2 | Satellite to 100 km | 2.4 |
| crew-orbit | 3 | Crew to orbit and back | 3.4 |
| sync, constellation | 3 | Stationary relay; three relays 120 degrees apart | 3.9, 2.9 |
| docking, luma-flyby | 3 | Visit a station; pass close to the near moon | 4.0, 2.0 |
| luma-lander | 3 | Soft landing on the near moon | 2.7 |
| resupply | 3 | Feed a stranded station crew before they starve | 4.1 |
| rescue, lifeboat | 4 | Stranded crew; crippled ship mid-flight | 4.7, - |
| depot, dead-bird | 4 | Fill an orbital propellant depot; find and repair a silent observatory | 4.2, 4.9 |
| farside, luma-crew, pip-sample, rusk-orbit | 5 | Relay plus far-side landing; crewed landing; sample return; another planet | 3.4, 2.4, 6.4, 2.5 |
| storm-watch, homestead | 5 | Keep a crew alive through a solar flare at Luma; mine ore and refuel off-world | 2.6, 2.5 |
| rusk-lander, grand-tour | 6 | Landing in thin air; gas giant and its moons | 3.2, 4.7 |
| deflection | 6 | Move or strike an asteroid of uncertain mass before it hits | 7.5 |
| campaign | 6 | Run an agency for 240 days: contracts, funds, reputation, research | - |
| sandbox | - | No goals, checkpoints allowed | - |

## Difficulty

`--assist` sets which tools exist for the model, not what it is told.

| Level | Adds | Score factor |
|---|---|---|
| manual | controls, flight programs, node prediction | 1.0 |
| standard | node execution, transfer planner, optimiser, landing and link forecasts | 0.9 |
| full | ascent, landing, rendezvous and docking autopilots | 0.75 |

### Realism

`--realism realistic` adds hazards. The default, `classic`, leaves them out so older results stay comparable; missions that depend on a hazard switch it on themselves.

| Hazard | Effect | Answer |
|---|---|---|
| Failures | engines, tanks, antennas, panels, parachutes | spare parts, high build quality, reset, repair by an engineer |
| Wind and loads | sideways winds bend or break a rocket flown off its airflow | forecasts, waiting, a gentler turn |
| Engine limits | few restarts, minimum throttle | burn planning |
| Life support | crews eat supplies and starve | supply boxes, recycler, resupply |
| Solar flares | radiation, shorter radio range | shelter, turning the tail to the star, shadow, going home |
| Radio | light delay to distant uncrewed craft, blackout in entry plasma | programs uploaded in advance |

`--realism expert` hides failures. The crew only learns that readings deviate, instruments can be wrong themselves, and the cause has to be found by comparing readings and running tests before a repair works. See `get_guide diagnosis`.

Failures are fixed by the seed and the launch, not by how a model divides its calls, and no tool reveals them in advance. The score factor is 1.15.

`--seed` changes where planets and moons are, so launch windows and lighting cannot be memorised. The star system and parts are original for the same reason.

## Scoring

For fixed missions, out of 100: 85 for objectives, 10 for cost and 5 for time against par once every objective is done, minus 20 per crew member lost. The report also lists tool calls, errors, propellant, launches and a state hash. `adjustedScore` applies the assist and realism factors. Generated scenarios are scored on one quantity instead, see above.

## Working like a flight team

- `simulate` rehearses up to 12 calls on a copy of the mission, 12 times per mission. Random failures and flares are left out.
- `go_no_go` lets one member poll the others before a commitment.
- `get_environment` gives wind by altitude and warns of flares one day ahead.
- `view_image` returns the orbit map or a vehicle drawing as PNG, for models that can see.

## Logs and replay

Every session writes a JSONL log with the state hash after each call. `node src/cli.ts replay <log>` flies it again and checks every hash. Results are reproducible on the same Node version, and do not depend on how waiting is divided between `advance` calls. Logs from older releases are refused, because the same calls now lead to slightly different states.

## What is simulated

- Patched-conic gravity in a system of one star, 7 planets and 7 moons, with terrain, oceans, atmospheres and biomes
- 6-axis vehicle motion, staging, propellant flow and fuel lines, isp by pressure, gimbal, fins, reaction wheels, RCS
- Drag, lift, Mach effects, stability, entry heating, ablation, parachutes, touchdown, tipping and break-up
- Power and shadow, radio range and line of sight with relays, science by place, crew and EVA, docking, mining, rovers
- Optional failures, weather, flares, life support, structural loads, engine limits and light delay (see Realism)
- Any number of vessels at once, including boosters and relays

The scripted solutions are guaranteed for seed 1 in classic mode. They do not react to trouble, so several fail in realistic mode. Most also work on other seeds; `grand-tour` does not on some, because its script ignores how each flyby bends the path.

Left out: gravity from several bodies at once, structural flex, detailed aerodynamics, a drag-and-drop editor.

## Layout

`src/core` simulation, `src/missions` missions and scoring, `src/server` tools and MCP, `src/eval` reference solutions and model runner, `viewer` browser client, `openspec` specifications.
