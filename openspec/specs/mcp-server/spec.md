# mcp-server Specification

## Purpose

Defines the interface used by language models to operate the simulator.

## Requirements

### Requirement: Transports
The server SHALL support MCP over stdio and streamable HTTP.

#### Scenario: Stdio
- **WHEN** a client connects by stdio
- **THEN** tools can be listed and called

### Requirement: Actionable errors
Failed calls SHALL return an MCP tool error with cause and remedy and SHALL NOT corrupt state.

#### Scenario: Invalid argument
- **WHEN** a call has an invalid argument
- **THEN** the error names it and state is unchanged

### Requirement: Assist gating
Tools above the mission assist level SHALL be refused.

#### Scenario: Manual level
- **WHEN** the transfer planner is called at manual level
- **THEN** the call is refused

### Requirement: Team sessions
Multiple HTTP clients SHALL share one mission with names, roles and a message log. In a divided session each client SHALL see only what its role holds.

#### Scenario: Two agents
- **WHEN** two clients connect to one server in an ordinary team session
- **THEN** both see the same vessels and each other's messages

#### Scenario: Role limits
- **WHEN** an observer issues a flight command
- **THEN** the call is refused

### Requirement: Unread message notice
Team members SHALL be told of unread team messages in the results of their other calls.

#### Scenario: Message while busy
- **WHEN** one member posts and another then calls any tool
- **THEN** the second member's result states how many messages are unread

### Requirement: Rehearsal
Callers SHALL be able to try a limited number of command sequences on a hazard-free copy of the mission.

#### Scenario: Trial ascent
- **WHEN** an ascent is rehearsed
- **THEN** results are returned and the real mission is unchanged

### Requirement: Polls
Team members SHALL be able to call and answer go/no-go polls.

#### Scenario: No-go
- **WHEN** one member votes no-go
- **THEN** the poll result shows who objected and why

### Requirement: Images
Callers SHALL be able to request a rendered map or vehicle drawing as an image.

#### Scenario: Map
- **WHEN** a map is requested
- **THEN** a PNG image of orbits and positions is returned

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
