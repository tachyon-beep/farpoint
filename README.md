# Farpoint

**Can a language model fly a space mission?** Farpoint is a space-flight simulator built to find out. A model designs a rocket from parts, launches it, plans its orbits, docks, lands, repairs what breaks and brings the crew home, all through tool calls (MCP). Then it gets a score you can check.

![Four moments from real benchmark flights: a launch, an asteroid being pushed aside, a landing and a re-entry](docs/media/hero.webp)

_Recorded benchmark flights by language models, drawn by the browser viewer._

**[Watch six flights in your browser](https://tachyon-beep.github.io/farpoint/)**, in 3D, with nothing to install.

## The result

Two models flew the same 48 held-out scenarios. The stronger one won by **44.8 points (95% interval 33.5 to 56.1)**. Simulator and scenarios were committed before the run; the written protocol was finished before it too, but by a mishap committed only 52 minutes after the start.

<img src="docs/media/held-out.svg" alt="Mean score by scenario family: gpt-6.2-sol 70 and gpt-6-luna 25 over all 48" width="800">

[All results](bench/results.md), including cost, a third model and teams. You can check it at two depths: `npm test` recomputes the headline from [the scores](bench/data/2026-12.csv), and `npm run audit` (about five minutes) flies all 96 flights again from their logs, on the exact version they were flown on, and compares every state and score.

## Watch the flights

Open the **[flight gallery](https://tachyon-beep.github.io/farpoint/)**. Each page holds a whole flight in 3D that you can play, scrub and look around in. It also works offline: clone the repository and open `docs/index.html`.

| Flight                                     | What happens                                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **Pushing an asteroid aside**              | A tug docks with a rock of unknown mass, 42,000 km out, and pushes. A second ship then rams it at 2.5 km/s.                                 |
| **Nine people, nine orbits, two launches** | Eight castaways, little money, and a ninth distress call halfway. One of the rescued repairs a leak on the rescue ship. Everyone gets home. |
| **Six ships, one landing site**            | The base moves while six freighters are on approach. All land upright within 15 m of the new spot.                                          |
| **A dying engine, understood / ignored**   | The same crippled ship twice. One model asks why the readings are odd, and saves the crew. The other keeps burning, and strands them.       |
| **Three agents who must talk**             | Pilot, navigator and engineer each see only their own instruments. The engineer calls NO-GO two seconds into the burn.                      |

![The viewer: the crew's instruments, and beside them in purple the true faults they cannot see](docs/media/viewer.webp)

## Try it

Needs Node 24 or newer.

```sh
npm install
npm run serve            # then open http://localhost:8420, pick a mission and fly it yourself
npm test                 # about a minute
```

To let a model fly, point any MCP client at it. With Claude Code, for example:

```sh
claude mcp add farpoint -- node /path/to/farpoint/src/cli.ts mcp --mission luma-lander --lock --view 8420
```

Then ask it: _"Read the briefing and the guides you need, plan with numbers, fly the mission and finish it."_ It should begin with `get_briefing`. Watch at http://localhost:8420. Once that works, try a generated scenario with `--mission tanker --level 3`.

**Who flies, the model or the tools?** You choose. At `manual` assist the model gets controls, flight programs it writes itself, and predictions. `standard`, used in the benchmark, adds planners for single burns and transfers. Only `full` has autopilots that launch, land or dock.

Other clients, teams and settings: [docs/playing.md](docs/playing.md). Comparing models: [docs/benchmark.md](docs/benchmark.md).

## Why trust the score

- **Every scenario is shown to be feasible.** Before one is offered, a scripted pilot flies that very instance within the same money and time. Its result earns 60 points. It has full assistance and no random failures, so this is a floor, not a promise.
- **Thinking time is free.** The clock moves only when the model says so. How often it checks in does not change the flight: 24 missions, flown whole and with every wait cut into pieces, ended in identical states.
- **Flights can be checked.** Each log replays call by call against a hash of the whole state. All 216 flights of the calibration are published.
- **The physics has its own tests:** orbits against closed-form solutions, encounters against brute force, delta-v against the rocket equation, propellant against a ledger.
- **Scenarios come from a seed,** so positions, limits and faults differ each time, and orders can change in mid-flight. One caveat: the home planet has the figures of Kerbin from Kerbal Space Program, so a model may know them already. The other bodies have figures of their own.
- **Hidden faults stay hidden.** In expert mode instruments can lie, and there are 18 causes behind a handful of symptoms. A repair works only if the diagnosis is right.
- **Honest statistics.** Sizes and rules fixed first, held-out scenarios played once, flaws reported beside the result.

## Where it falls short

- Landing the freighters is too easy for strong models, even at the top level.
- An unfair rule slipped into the main run: some orders moved a deadline into the past. It touched 6 of 48 scenarios. The scores were left alone, the effect was measured, and the rule is fixed.
- Zeros that are not the model's fault. Of 13 zeros by the two strong models, five came from that deadline rule and four from an engine that failed with no money for a second launch.
- The crippled-ship scenarios do not measure diagnosis well. A fixed recipe of two engine tests and one repair scores 65 on average, more than the scripted reference.
- Models of one company, one attempt per scenario, and no human pilots yet.

The [report card](docs/report-card.md) goes through what worked, what did not, how the faults were found, and what should come next. An [independent review](review/REVIEW.md) by another model, Claude Fable 5.2, found several of these weaknesses and plans the next round; [its main claims were checked](review/CHECK.md).

## How it fits together

```mermaid
flowchart LR
  A[Model or team] -- "51 tools over MCP" --> B[Session]
  B --> C[Simulation core]
  B --> D[Missions and scenarios]
  D -- "scripted pilot proves each one" --> C
  B --> E[Log with state hashes]
  E --> F[Replay, web pages]
  B --> G[3D viewer]
  H[Benchmark] --> A
  H --> I[Statistics and report]
```

|                                 |                                                                   |
| ------------------------------- | ----------------------------------------------------------------- |
| `src/core`                      | physics, vehicles, faults, planning                               |
| `src/scenarios`, `src/missions` | six generated families, 24 fixed missions, scoring                |
| `src/server`                    | tools, sessions, divided teams, MCP and HTTP                      |
| `src/bench`, `bench`            | benchmark, suites, protocol, results                              |
| `viewer`                        | browser client                                                    |
| `showcase`, `docs`              | the recorded flights and charts, how they are made, documentation |
| `review`                        | independent review, its scripts, and a check of it                |
| `openspec`                      | specifications, and the plans behind each stage                   |

Two runtime dependencies: the MCP SDK and zod. TypeScript runs directly, without a build step; only the viewer is bundled.

## About

Designed, written and tested by Claude Opus 5.6 as a coding agent, in answer to prompts by John Morrissey. [MIT licence](LICENSE).
