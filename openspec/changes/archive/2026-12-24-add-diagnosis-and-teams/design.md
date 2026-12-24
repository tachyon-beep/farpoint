# Design

## Context

`VPart.fault` is one of six labels that `careOf` and `get_parts` print. Roles gate which tools may be called, not what they return. A client names its own role in the address. `/api/state`, `/api/report` and `/api/frames` bypass `Session.call` and need no identity.

## Goals / Non-Goals

**Goals:** evidence that must be combined; teams that need to talk; three arrangements that can be compared on the same scenario.

**Non-Goals:** electrical or fluid network simulation, grading of language, protection against a member with access to the server's files or memory.

## Decisions

**1. Faults are small models acting on real quantities.** Each entry changes a physical effect (thrust, flow, charge, torque, heat, signal). About 14 faults cover propulsion, power, attitude, communication and instruments. Symptoms come from the simulation and combine without scripted cases.

**2. One instrument layer.** `VARS`, status, samples, programs, autopilots and public views read through it. Physics, scoring and the referee view use true values. If any path returned the truth, comparing two tools would expose a bad sensor for free.

**3. Ownership is applied to names, not to finished text.** Each variable, field, event type and informing tool has one owner area. Requests that name a foreign quantity are refused before they run. Structured replies lose foreign fields before they become text, and tools whose replies are prose, such as `get_parts`, belong to one area as a whole.
- Programs may watch any quantity, because the vessel's computer reads it and nobody is told. Refusing them would have left the pilot unable to fly an ascent. Program variables cannot be read back, since they could hold a copy.
- An area whose usual holder is missing goes to a stand-in, so teams of any size cover everything.

**4. Tokens for divided sessions.** The server prints one token per role and one for the referee. `/mcp` and all `/api` addresses require one. Ordinary sessions keep today's behaviour.

**5. Four tool additions.** `get_telemetry` (channels with recent history), `run_test` (named procedures), `ready`, and an optional suspected fault on the existing repair and reset actions.

**6. The third arrangement separates two effects.** A full-access soloist against a divided team mixes less information with more heads. A soloist who switches roles has divided access but one head.

**7. `stricken` injects its fault as scenario data.** The witness must then handle it with random hazards off, so gate B covers diagnosis too.

## Risks / Trade-offs

- [Information leaks through an unexpected path] → Three tests: every tool as every role, a scan for fault names, and a differential test in which one sensor is biased and no channel may return the true value.
- [Diagnosis becomes guessing] → The scripted diagnostician must beat random repair clearly on every fault.
- [Autopilots fail oddly on bad readings] → Intended in expert mode; the guide says so.
