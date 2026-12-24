# Spec Delta

## MODIFIED Requirements

### Requirement: Team sessions
Multiple HTTP clients SHALL share one mission with names, roles and a message log. In a divided session each client SHALL see only what its role holds.

#### Scenario: Two agents
- **WHEN** two clients connect to one server in an ordinary team session
- **THEN** both see the same vessels and each other's messages

#### Scenario: Role limits
- **WHEN** an observer issues a flight command
- **THEN** the call is refused
