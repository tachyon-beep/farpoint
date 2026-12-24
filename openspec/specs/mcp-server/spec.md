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
Multiple HTTP clients SHALL share one mission with names, roles and a message log.

#### Scenario: Two agents
- **WHEN** two clients connect to one server
- **THEN** both see the same vessels and each other's messages

#### Scenario: Role limits
- **WHEN** an observer issues a flight command
- **THEN** the call is refused

### Requirement: Unread message notice
Team members SHALL be told of unread team messages in the results of their other calls.

#### Scenario: Message while busy
- **WHEN** one member posts and another then calls any tool
- **THEN** the second member's result states how many messages are unread
