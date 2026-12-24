## Context

The caller is an LLM issuing a few hundred tool calls with seconds to minutes between them. It cannot close a 50 Hz control loop, but it can plan, write guidance laws, and react to events. Fidelity target is Kerbal Space Program: patched conics, part trees, staging, 6-DOF rigid-body flight, simplified aerodynamics and heating.

## Goals / Non-Goals

**Goals:** determinism; missions solvable but not trivially; failures with diagnosable causes; fast (an ascent in about a second); one process for simulation, MCP and viewer.

**Non-Goals:** N-body dynamics, structural flex, CFD, multiplayer real time, graphical vehicle editor.

## Decisions

**TypeScript on Node with native type stripping.** Fast enough numerically, first-class MCP SDK, shared language with the viewer, no build step. Python would be far slower in the tick loop; Rust is not installed and complicates distribution.

**State is plain JSON.** Universe and vessels are plain objects; behaviour lives in functions. Save/load, state hashing, viewer snapshots and replay fall out of this.

**Turn-based clock.** Only `advance` (and tools that call it) moves time. It runs until a duration, a condition, or a critical event.

**Hybrid integration.** Coasting vessels follow analytic universal-variable Kepler propagation with precomputed SOI/atmosphere events. Vessels that are thrusting, in atmosphere, near ground or slewing use fixed ticks (0.02 s in air or near ground, 0.05 s in vacuum): kick-drift-kick for gravity and thrust, implicit update for drag (parachutes are stiff), semi-implicit Euler for rotation. Error budget: a zero-thrust tick path stays within 1e-6 relative energy of Kepler over 1000 s.

**All commanded vessels are simulated.** No single active vessel, so boosters, relays and dockings can be flown concurrently by a team. Uncommanded debris is propagated on rails and deleted on atmosphere or surface contact.

**Ground contact is event based.** Touchdown compares impact speed with part tolerance and tilt with support footprint; result is landed, tipped or destroyed. A spring-damper contact model is stiff and adds no planning value.

**Flight programs, not code execution.** A program is JSON: ordered phases with steering/throttle expressions and `until` conditions, plus triggers. Expressions use a small whitelisted language evaluated every tick. This gives the model closed-loop control without running arbitrary code.

**Assist levels as difficulty.** `manual`: controls, programs, node prediction. `standard`: adds node execution, transfer planner and node optimiser. `full`: adds ascent, landing, rendezvous and docking autopilots. The level is fixed when the mission starts and recorded in the score.

**Original star system, seedable.** Scale resembles KSP but constants and names differ, and a seed shifts orbital phases, so memorised delta-v maps and launch windows do not transfer.

**Probe control needs a link.** Uncrewed vessels accept commands only with a comm path; uploaded programs, nodes and autopilots keep running out of contact.

**Reference solutions run through the tool layer.** They prove missions are solvable and double as end-to-end tests.

## Risks / Trade-offs

- Rails/tick transitions may drift or thrash -> transition test, and settle criteria before returning to rails.
- SOI entry can be stepped over at high speed -> swept closest-approach test plus bisection; the predictor and the simulator share that function.
- Vehicle-level aerodynamics is approximate -> documented; stability still depends on centre of mass and fins.
- Floating-point trigonometry may differ between Node versions -> determinism is claimed for one version only.
- Too many tools can swamp a model -> consolidated tools, compact outputs, errors that state the remedy.
