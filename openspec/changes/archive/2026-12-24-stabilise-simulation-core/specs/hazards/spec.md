# Spec Delta

## ADDED Requirements

### Requirement: Ignition accounting
An ignition SHALL be counted only when an engine goes from not burning to burning.

#### Scenario: Long burn with frequent checks
- **WHEN** an engine burns for 60 seconds while the caller advances in steps of 5 seconds
- **THEN** one ignition is counted

### Requirement: Failure keys
Failures and the luck of resets and repairs SHALL depend on mission, seed, launch number and the part's type and order in the design, and SHALL NOT depend on names chosen by the caller.

#### Scenario: Renamed part
- **WHEN** the same design is launched with different part names
- **THEN** the same parts fail at the same times, and resets and repairs have the same outcomes

#### Scenario: Different missions
- **WHEN** two missions run with the same seed
- **THEN** their failures are drawn independently

### Requirement: Loss of the control unit
An uncrewed vessel without a working probe core SHALL accept no commands, while a program already running continues.

#### Scenario: Single core fails
- **WHEN** the only core of an uncrewed vessel fails
- **THEN** commands are refused with the reason, except a reset of that core

#### Scenario: Spare core
- **WHEN** a second core still works
- **THEN** the vessel obeys as before
