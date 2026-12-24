# mission-evaluation Specification

## Purpose

Defines missions and how performance on them is judged.

## Requirements

### Requirement: Mission library
The simulator SHALL provide missions from suborbital flight to interplanetary landing with briefs, constraints and scored objectives.

#### Scenario: Brief
- **WHEN** a mission starts
- **THEN** goal, objectives, points and limits are returned

### Requirement: Scoring
Scores SHALL combine objectives, safety and efficiency and report usage counts.

#### Scenario: Finish
- **WHEN** a mission is finished
- **THEN** a JSON report gives objective results, score, cost, propellant, mission time, tool calls and errors

### Requirement: Replay
Every session SHALL be logged and re-executable to the same state hash.

#### Scenario: Replay log
- **WHEN** a log is replayed
- **THEN** the final hash matches

### Requirement: Reference solutions
Core missions SHALL have scripted solutions that use only public tools.

#### Scenario: Solvable
- **WHEN** reference solutions run
- **THEN** each reaches full objectives

### Requirement: Agent runner
The project SHALL provide a runner that plays missions with one model or a team through MCP.

#### Scenario: Unavailable model
- **WHEN** the model endpoint fails
- **THEN** the run ends with a recorded error and partial score

### Requirement: Contingency missions
The library SHALL include missions on resupply, orbital refuelling, repair, storm sheltering, local resources, asteroid deflection and a campaign, each with a scripted solution.

#### Scenario: Solvable
- **WHEN** reference solutions run
- **THEN** each new mission reaches its objectives

### Requirement: Open-ended scores
Generated scenarios SHALL report the achieved quantity in its own unit and a normalised score: 0 for no result, 60 for the witness result, 100 at a stated bound, linear up to the witness result, and above it linear where the bound is a natural maximum or by ratio where it is not.

#### Scenario: Better than the witness
- **WHEN** a flight delivers more than the witness did
- **THEN** its score exceeds 60

#### Scenario: Partial result
- **WHEN** a flight delivers half of the witness result
- **THEN** its score is 30

#### Scenario: Crew lost
- **WHEN** a crew member dies who could have been saved
- **THEN** 20 points are taken from the normalised score, which does not fall below 0

### Requirement: Scenario identity
Reports and logs SHALL record family, level, seed, assist, realism, world and directives issued.

#### Scenario: Report
- **WHEN** a generated scenario is finished
- **THEN** the report allows the same scenario to be started again
