# hazards Specification

## Purpose

Defines optional sources of uncertainty and physical limits that missions must plan around.

## Requirements

### Requirement: Realism setting
A mission SHALL run as classic or realistic, recorded in the score report and log; classic SHALL have none of the hazards unless the mission forces them.

#### Scenario: Classic flight
- **WHEN** a mission runs as classic
- **THEN** no failure, weather, consumption or delay occurs

### Requirement: Part failures
Realistic flights SHALL be subject to part failures fixed by seed and design, reduced by paying for higher quality parts.

#### Scenario: Repeatable
- **WHEN** the same launch is repeated with the same seed
- **THEN** the same parts fail at the same points

#### Scenario: Redundancy
- **WHEN** one of several engines fails
- **THEN** the vessel continues on the others and an anomaly is reported

### Requirement: Weather
Atmospheres SHALL have winds varying with height and time that can be forecast; dust storms SHALL cut sunlight on Rusk.

#### Scenario: Forecast
- **WHEN** the environment is queried before launch
- **THEN** winds by altitude are given for coming hours

### Requirement: Solar storms
Flares SHALL occur on a seeded schedule with about one day of warning, raising crew dose and weakening radio links.

#### Scenario: Warning
- **WHEN** a flare is due within a day
- **THEN** the environment report states its start and strength

### Requirement: Load limits
Excess sideways air load SHALL break a vehicle, and sustained high acceleration SHALL harm crew.

#### Scenario: Overload
- **WHEN** a vehicle flies at high dynamic pressure and large angle of attack
- **THEN** it breaks up and the event states the load and limit

### Requirement: Engine limits
Realistic engines SHALL have limited ignitions, minimum throttle and small thrust scatter.

#### Scenario: Out of ignitions
- **WHEN** an engine is restarted more often than rated
- **THEN** it does not light and an anomaly states why

### Requirement: Communication effects
Commands to distant uncrewed vessels SHALL take effect after the signal travel time, and links SHALL drop in entry plasma.

#### Scenario: Distant probe
- **WHEN** a command is sent to a probe 100 light seconds away
- **THEN** it is executed 100 seconds later and the result is reported as an event
