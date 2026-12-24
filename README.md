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
| director | everything |
| pilot | fly, advance time, plan, science |
| navigator | plan burns, set targets |
| engineer | design, launch, operate parts, recover |
| scientist | experiments and crew |
| observer | read only |

### Let the runner drive a model

```sh
ANTHROPIC_API_KEY=... node src/cli.ts play --mission orbit --assist manual --model <model-id>
OPENAI_API_KEY=...    node src/cli.ts play --mission farside --provider openai --model <model-id> --team director,navigator
```

`--base-url` points at any compatible endpoint. `--repeat 5` runs seeds 1 to 5. Results and full transcripts go to `runs/`.

## Missions

| Id | Tier | Goal |
|---|---|---|
| hop, space | 1 | Suborbital crewed flights |
| orbit, crew-orbit | 2 | Satellite to 100 km; crew to orbit and back |
| sync, constellation | 3 | Stationary relay; three relays 120 degrees apart |
| docking, luma-flyby | 3 | Visit a station; pass close to the near moon |
| rescue, luma-lander, lifeboat | 4 | Stranded crew; soft landing; crippled ship mid-flight |
| farside, luma-crew, pip-sample, rusk-orbit | 5 | Relay plus far-side landing; crewed landing; sample return; another planet |
| rusk-lander, grand-tour | 6 | Landing in thin air; gas giant and its moons |
| resupply | 3 | Feed a stranded station crew before they starve |
| depot, dead-bird | 4 | Fill an orbital propellant depot; find and repair a silent observatory |
| storm-watch, homestead | 5 | Keep a crew alive through a solar flare at Luma; mine ore and refuel off-world |
| deflection | 6 | Move or strike an asteroid of uncertain mass before it hits |
| campaign | 6 | Run an agency for 240 days: contracts, funds, reputation, research |
| sandbox | - | No goals, checkpoints allowed |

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

Failures are fixed by the seed and the launch, not by how a model divides its calls, and no tool reveals them in advance. The score factor is 1.15.

`--seed` changes where planets and moons are, so launch windows and lighting cannot be memorised. The star system and parts are original for the same reason.

## Scoring

Out of 100: 85 for objectives, 10 for cost and 5 for time against par once every objective is done, minus 20 per crew member lost. The report also lists tool calls, errors, propellant, launches and a state hash. `adjustedScore` applies the assist and realism factors.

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
