# time-stepping Specification

## Purpose

Defines how simulated time moves, so that results depend on what a caller commands and when, never on how often it looks.

## Requirements

### Requirement: Independence from call pattern
The state at a given time SHALL be identical however the waiting before it was divided between advance calls, provided the same commands were given at the same times.

#### Scenario: Split waiting
- **WHEN** a recorded flight is repeated with each advance divided into shorter pieces that keep its stop conditions
- **THEN** the final state hash equals that of the original flight

#### Scenario: Sampling and conditions
- **WHEN** the same interval is advanced with samples or with a condition that never becomes true
- **THEN** the final state hash equals that of a plain advance

### Requirement: Events reported once
Events and completed objectives SHALL be reported exactly once and SHALL NOT be withdrawn, however waiting is divided.

#### Scenario: Supplies run low
- **WHEN** a flight in which supplies run low is flown in one call and in many
- **THEN** the replies together contain the same events at the same times, each once

### Requirement: Calls without effect
Calls that change nothing about a vessel or its surroundings SHALL NOT change any later result. This includes reads, rehearsals, messages, polls, lists and refused calls.

#### Scenario: Status between pieces
- **WHEN** status, forecasts, rehearsals, messages and refused commands occur between advance calls
- **THEN** the final state hash is unchanged

### Requirement: Complete state hash
The state hash SHALL cover everything that influences later results, including the star system.

#### Scenario: Different world
- **WHEN** two missions differ only in the mass of one moon
- **THEN** their state hashes differ

### Requirement: Log version
Logs SHALL carry a format version and replay SHALL refuse versions it cannot reproduce.

#### Scenario: Old log
- **WHEN** a log from an earlier version is replayed
- **THEN** replay stops with a message naming both versions
