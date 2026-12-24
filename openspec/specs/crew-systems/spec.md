# crew-systems Specification

## Purpose

Defines what crew need, what they can do, and what harms them.

## Requirements

### Requirement: Professions
Crew SHALL be pilots, engineers or scientists with distinct benefits.

#### Scenario: Scientist
- **WHEN** a scientist is aboard when an experiment is run
- **THEN** the result is worth more

### Requirement: Life support
Realistic crew SHALL consume supplies, be warned before they run out, and be lost if deprived too long.

#### Scenario: Running low
- **WHEN** supplies fall below one day
- **THEN** an event warns the caller

#### Scenario: Resupply
- **WHEN** supplies are transferred to a starved vessel in time
- **THEN** the crew recover

### Requirement: Radiation
Crew SHALL accumulate dose outside planetary protection, reduced by shelter, orientation and shadow.

#### Scenario: Shelter
- **WHEN** a flare hits a vessel with a shelter
- **THEN** its crew receive a quarter of the dose

### Requirement: Repair
Crew on EVA SHALL be able to repair faults on their own or a nearby vessel, engineers reliably and others sometimes. In expert mode the repair SHALL also need the correct cause.

#### Scenario: Engineer repair
- **WHEN** an engineer repairs a failed antenna whose fault is known or correctly named
- **THEN** the antenna works again
