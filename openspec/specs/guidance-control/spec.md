# guidance-control Specification

## Purpose

Defines how vehicles are steered and how manoeuvres are planned.

## Requirements

### Requirement: Attitude modes
The simulator SHALL hold orbital, surface, target, node, pitch/heading and fixed attitudes.

#### Scenario: Prograde hold
- **WHEN** prograde is commanded in orbit
- **THEN** the nose settles within 1 degree of the velocity vector

### Requirement: Manoeuvre nodes
Callers SHALL be able to add, inspect and remove nodes, and at standard assist execute them.

#### Scenario: Execute
- **WHEN** a node is executed with adequate delta-v
- **THEN** the residual is below 0.5 m/s

### Requirement: Flight programs
Callers SHALL be able to upload phased programs with expressions and triggers that run every tick.

#### Scenario: Ascent program
- **WHEN** a program defines pitch as a function of altitude
- **THEN** the vehicle follows it without further calls

#### Scenario: Bad expression
- **WHEN** a program contains an unknown variable
- **THEN** upload fails and names the variable

### Requirement: Planning tools
At standard assist the simulator SHALL plan transfers to moons, planets, parent bodies and vessels, and optimise nodes against a goal.

#### Scenario: Moon transfer
- **WHEN** a transfer to a moon is planned from low orbit
- **THEN** the proposed node predicts an encounter

### Requirement: Autopilots
At full assist the simulator SHALL provide ascent, landing, rendezvous and docking autopilots.

#### Scenario: Restricted
- **WHEN** an autopilot is requested below full assist
- **THEN** the call is refused stating the required level

### Requirement: Landing rehearsal
At standard assist the simulator SHALL predict where an unpowered descent ends, including drag and heating, without changing the mission.

#### Scenario: Entry burn planned
- **WHEN** a landing is rehearsed after a planned entry burn
- **THEN** landing coordinates, peak load and heating are returned and the simulation state is unchanged

### Requirement: Node attitude in programs
A program phase with attitude node SHALL point the vessel along the next planned burn and SHALL hold the last direction once that burn is used up.

#### Scenario: Turn in a program
- **WHEN** a program sets attitude node with a burn planned
- **THEN** the pointing error falls below one degree, as it does with direct control

### Requirement: Fresh pointing error
Conditions on pointing error SHALL refer to the attitude commanded by the current phase.

#### Scenario: New phase
- **WHEN** a phase commands a new attitude and ends on a small pointing error
- **THEN** the phase lasts until the vessel has turned

### Requirement: Restart warning
Program checks SHALL warn when a throttle expression can fall to zero and rise again on an engine with limited ignitions.

#### Scenario: Clamp to zero
- **WHEN** an uploaded landing phase uses a throttle clamped between 0 and 1 on such an engine
- **THEN** the program is accepted with a warning that names the ignitions left
