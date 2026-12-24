# Spec Delta

## ADDED Requirements

### Requirement: Scenario display
The viewer SHALL show family, level, measured quantity and current score, and SHALL show directives when they are issued.

#### Scenario: Directive issued
- **WHEN** a directive changes the mission
- **THEN** a notice shows it and the objectives are updated

### Requirement: Observer knowledge
The viewer SHALL show hidden faults only when it was started in referee mode.

#### Scenario: Default mode
- **WHEN** an expert mission is watched normally
- **THEN** the viewer shows readings but not the hidden fault
