# Spec Delta

## ADDED Requirements

### Requirement: Unreachable objectives
Objectives SHALL be able to declare conditions that rule them out, and the simulator SHALL say when such a condition occurs. It makes no claim about objectives that are merely unlikely.

#### Scenario: Crew lost
- **WHEN** a crew member dies in a mission that requires everyone home
- **THEN** an event and later briefings mark that objective as unreachable with the reason

### Requirement: Design errors
Every malformed design SHALL be answered with a message naming the part at fault.

#### Scenario: Two parts on one joint
- **WHEN** two parts are attached to the same end of a third
- **THEN** the reply names both parts and the occupied joint
