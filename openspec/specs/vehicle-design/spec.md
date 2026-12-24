# vehicle-design Specification

## Purpose

Defines how vehicles are described, validated and analysed before flight.

## Requirements

### Requirement: Part catalogue
The simulator SHALL provide command, tank, engine, booster, structural, aerodynamic, thermal, recovery, power, comms, science, docking and landing parts with physical data.

#### Scenario: Filter
- **WHEN** a caller lists parts in a category
- **THEN** only parts of that category are returned with mass, cost and performance

### Requirement: Design format
A design SHALL be a JSON part tree with stack and radial attachment, symmetry counts, stages in firing order, and fuel lines.

#### Scenario: Symmetry
- **WHEN** a radial part has count 4 and a child
- **THEN** four parts and four children are created

### Requirement: Validation
Invalid designs SHALL be rejected with every problem listed; risky designs SHALL return warnings.

#### Scenario: Unknown part
- **WHEN** a design references an unknown part
- **THEN** the error names it and suggests similar parts

#### Scenario: Weak first stage
- **WHEN** first-stage thrust-to-weight is below 1
- **THEN** a warning is returned

### Requirement: Performance analysis
The simulator SHALL report mass, cost, thrust-to-weight, burn time and vacuum and sea-level delta-v per stage.

#### Scenario: Single stage
- **WHEN** a one-stage vehicle is analysed
- **THEN** delta-v equals the rocket equation within 1%

### Requirement: Released payloads
Design analysis SHALL report the mass and delta-v of controllable craft released during staging.

#### Scenario: Lander and relay
- **WHEN** a design releases a craft with its own probe core and engine
- **THEN** that craft is listed with its own delta-v
