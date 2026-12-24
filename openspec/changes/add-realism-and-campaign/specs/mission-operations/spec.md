## ADDED Requirements

### Requirement: Resource transfer
Resources SHALL be movable between parts of one vessel, including docked ones.

#### Scenario: Refuel
- **WHEN** propellant is moved from a docked tanker
- **THEN** the receiving tanks gain what the tanker loses

### Requirement: Prospecting
Ore richness SHALL vary by place and be revealed by orbital survey.

#### Scenario: Survey
- **WHEN** a body is surveyed from orbit
- **THEN** richness at a site can be queried

### Requirement: Asteroids
Vessels SHALL be able to grab an asteroid and change its orbit, or strike it to transfer momentum.

#### Scenario: Tug
- **WHEN** a vessel attached to an asteroid burns its engine
- **THEN** the combined orbit changes as one mass
