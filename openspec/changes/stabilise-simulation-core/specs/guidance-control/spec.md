# Spec Delta

## ADDED Requirements

### Requirement: Node attitude in programs
A program phase with attitude node SHALL point the vessel along the next planned burn and SHALL hold the last direction once that burn is used up.

#### Scenario: Turn in a program
- **WHEN** a program sets attitude node with a burn planned
- **THEN** the pointing error falls below one degree, as it does with direct control

### Requirement: Fresh pointing error
Conditions on pointing error SHALL refer to the attitude commanded by the current phase.

#### Scenario: New phase
- **WHEN** a phase commands a new attitude and ends on a small pointing error
- **THEN** the phase lasts until the vessel has turned

### Requirement: Restart warning
Program checks SHALL warn when a throttle expression can fall to zero and rise again on an engine with limited ignitions.

#### Scenario: Clamp to zero
- **WHEN** an uploaded landing phase uses a throttle clamped between 0 and 1 on such an engine
- **THEN** the program is accepted with a warning that names the ignitions left
