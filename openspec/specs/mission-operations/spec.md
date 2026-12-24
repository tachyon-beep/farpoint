# mission-operations Specification

## Purpose

Defines spacecraft activities other than flying the vehicle.

## Requirements

### Requirement: Power
Vessels SHALL generate, store and consume electric charge; a probe with none SHALL be uncontrollable.

#### Scenario: Night side
- **WHEN** a solar-powered vessel is in shadow
- **THEN** panels produce nothing

### Requirement: Communications
Links SHALL depend on antenna power, distance and line of sight, including relays; uncrewed vessels SHALL need a link to accept commands.

#### Scenario: Occluded probe
- **WHEN** a probe without relay is behind a moon
- **THEN** commands are refused as no signal while its program continues

### Requirement: Science
Experiments SHALL give value by body, situation and biome, with diminishing repeats, by transmission or recovery.

#### Scenario: Repeat
- **WHEN** the same experiment is transmitted twice from one situation
- **THEN** the second yields less

### Requirement: Crew
Crewed vessels SHALL carry named crew who can go on EVA, transfer between docked or nearby vessels, and be lost.

#### Scenario: Crew loss
- **WHEN** a crewed part is destroyed
- **THEN** its crew are recorded as lost

### Requirement: Docking
Vessels with compatible ports SHALL dock when range, alignment and speed are within limits, merge, and undock.

#### Scenario: Docked
- **WHEN** two vessels dock
- **THEN** they become one vessel sharing resources and can be separated again

### Requirement: Surface operations
Landed vessels SHALL support experiments, resource extraction, rover driving and recovery at the home world.

#### Scenario: Recovery
- **WHEN** a vessel is landed on the home world
- **THEN** recovery returns crew, science and part value

### Requirement: Link forecast
At standard assist the simulator SHALL forecast contact periods for a vessel or a landing site from current orbits.

#### Scenario: Far-side site
- **WHEN** a forecast is requested for a site hidden from the home world while a relay orbits
- **THEN** only the periods served by the relay are listed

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
