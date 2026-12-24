## ADDED Requirements

### Requirement: Rehearsal
Callers SHALL be able to try a limited number of command sequences on a hazard-free copy of the mission.

#### Scenario: Trial ascent
- **WHEN** an ascent is rehearsed
- **THEN** results are returned and the real mission is unchanged

### Requirement: Polls
Team members SHALL be able to call and answer go/no-go polls.

#### Scenario: No-go
- **WHEN** one member votes no-go
- **THEN** the poll result shows who objected and why

### Requirement: Images
Callers SHALL be able to request a rendered map or vehicle drawing as an image.

#### Scenario: Map
- **WHEN** a map is requested
- **THEN** a PNG image of orbits and positions is returned
