## Why

There is no open benchmark environment that asks an LLM to do what a space agency does: read a brief, design a vehicle, plan a trajectory, fly it, and recover from mistakes. Kerbal Space Program has the right level of fidelity but is closed, real-time, and GUI-bound. We need a comparable simulator that is headless, deterministic and driven through MCP, so planning and execution can be scored.

## What Changes

- Add a deterministic simulator: patched-conic celestial mechanics, part-based vehicles, 6-DOF powered and atmospheric flight, heating, resources, comms, science, crew, docking and surface operations.
- Add flight-planning and guidance layers an LLM can use at tool-call cadence: manoeuvre nodes, trajectory prediction, uploaded flight programs, optional autopilots.
- Add an MCP server (stdio and HTTP) with assist levels that act as difficulty settings, and shared sessions with roles for teams.
- Add a mission library with objective scoring, a replayable log, reference solutions, and an agent runner.
- Add a browser viewer for watching, replaying and hand-flying missions.

Out of scope: N-body gravity, aerodynamic occlusion/CFD, structural flex, robotics parts, a drag-and-drop vehicle editor, light-speed signal delay.

## Capabilities

### New Capabilities
- `celestial-mechanics`: star system, orbits, spheres of influence, atmospheres, terrain, trajectory prediction
- `vehicle-design`: part catalogue, design format, validation, staging and performance analysis
- `flight-dynamics`: integration, propulsion, aerodynamics, heating, ground contact, time advance
- `guidance-control`: attitude control, manoeuvre nodes, flight programs, planners, autopilots
- `mission-operations`: resources, comms, science, crew, docking, surface operations, recovery
- `mcp-server`: tools, transports, assist levels, team sessions, errors
- `mission-evaluation`: mission library, scoring, logging, replay, agent runner
- `mission-viewer`: browser visualisation and hand flying

### Modified Capabilities

None.

## Impact

New Node/TypeScript project. Runtime dependencies: `@modelcontextprotocol/sdk`, `zod`. Viewer: `three` (bundled with `esbuild`). No existing code is affected.
