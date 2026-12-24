# team-operations Specification

## Purpose

Lets a group of agents fly one mission with divided knowledge, so that communication and coordination can be measured.

## Requirements

### Requirement: Divided information
In a divided team session each role SHALL receive only the readings, briefing and results that belong to it, and SHALL learn the rest through messages.

#### Scenario: Pilot asks for propellant
- **WHEN** the pilot requests vehicle status
- **THEN** attitude, speed and altitude are returned, and system readings are listed as held by the engineer

#### Scenario: No side doors
- **WHEN** a role uses expressions, stored program variables, rehearsals, samples, events or images
- **THEN** quantities belonging to another role are withheld there as well

### Requirement: Member access
A divided session SHALL bind each member to a role by a token issued at the start, and SHALL refuse tool and data requests without a valid token.

#### Scenario: Claimed role
- **WHEN** a member asks for another role or reads the public data address without a token
- **THEN** the request is refused

#### Scenario: Viewer
- **WHEN** a person watches a divided session
- **THEN** the viewer uses its own referee token, which is not shown to the members

### Requirement: Shared clock
In a divided session time SHALL advance only when all active members have marked themselves ready since the last advance, or when the director overrides, which is recorded.

#### Scenario: One member busy
- **WHEN** one member has not marked ready
- **THEN** advance is refused and names that member

#### Scenario: Member gone
- **WHEN** a member has made no call for a set number of calls by the others
- **THEN** that member no longer blocks the clock until it returns

### Requirement: Fair comparison
The same scenario SHALL be playable by a full-access soloist, by a divided team, and by a soloist who switches between the divided roles.

#### Scenario: Paired runs
- **WHEN** one scenario is started in all three arrangements
- **THEN** the starting states are identical
