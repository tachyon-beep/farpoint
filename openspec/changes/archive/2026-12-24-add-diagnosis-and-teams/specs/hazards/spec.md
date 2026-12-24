# Spec Delta

## MODIFIED Requirements

### Requirement: Realism setting
A mission SHALL run as classic, realistic or expert, recorded in the score report and log; classic SHALL have none of the hazards unless the mission forces them, and expert SHALL add hidden faults to the realistic hazards.

#### Scenario: Classic flight
- **WHEN** a mission runs as classic
- **THEN** no failure, weather, consumption or delay occurs

#### Scenario: Expert flight
- **WHEN** a part fails in expert mode
- **THEN** the caller is told of a deviation, not of the fault
