# scenario-generation Specification

## Purpose

Produces a large supply of comparable missions whose difficulty can be raised until even strong planners fall short.

## Requirements

### Requirement: Families and levels
The simulator SHALL generate scenarios from family, level from 1 to 5, seed, assist, realism and world, and the same values SHALL always give the same scenario.

#### Scenario: Repeatable
- **WHEN** a scenario is started twice with the same values
- **THEN** the initial state hash is identical

#### Scenario: Pressure rises
- **WHEN** the level rises for one family and seed
- **THEN** funds and time relative to the witness's needs never increase

### Requirement: Feasibility
A scenario SHALL be offered only if a scripted witness has completed that exact instance under its final limits and with its directives, seeing only tool replies and with random hazards off.

#### Scenario: Witness fails
- **WHEN** the witness cannot complete a generated instance
- **THEN** the instance is refused with the reason and another seed is suggested

#### Scenario: Room to improve
- **WHEN** the best possible result of an instance is less than 1.3 times the witness result
- **THEN** the instance is refused

### Requirement: Directives
A scenario SHALL be able to change its requirements during flight at times or conditions fixed by its seed, announced only when they occur.

#### Scenario: Funds cut
- **WHEN** the trigger of a directive occurs
- **THEN** an event states the new requirement, advance stops, and the briefing shows it from then on

#### Scenario: No early disclosure
- **WHEN** a caller asks any tool or rehearses before the trigger
- **THEN** nothing reveals that a directive is coming
